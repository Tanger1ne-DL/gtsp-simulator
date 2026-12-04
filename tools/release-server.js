#!/usr/bin/env node
"use strict";

/**
 * GTSP release / resource-pack static server.
 *
 * - Range requests (single byte range) with 206 responses
 * - CORS for Electron/Android local testing
 * - MIME types for exe/apk/zip/yml/json/sig
 * - loopback binding by default; use --host 0.0.0.0 for LAN/emulator testing
 *
 * Examples:
 *   node tools/release-server.js --root release --port 8780
 *   node tools/release-server.js --root "E:\...\ResourcePacks" --port 8780 --host 0.0.0.0
 */

const http = require("http");
const fs = require("fs");
const path = require("path");

const MIME = new Map([
  [".exe", "application/vnd.microsoft.portable-executable"],
  [".apk", "application/vnd.android.package-archive"],
  [".zip", "application/zip"],
  [".yml", "text/yaml; charset=utf-8"],
  [".yaml", "text/yaml; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".sig", "application/json; charset=utf-8"],
  [".blockmap", "application/octet-stream"],
  [".pem", "application/x-pem-file"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
  [".bin", "application/octet-stream"],
]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

function contentType(filePath) {
  return MIME.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
}

function parseArgs(argv) {
  const options = {
    root: path.resolve(__dirname, ".."),
    port: 8780,
    host: "127.0.0.1",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const consume = (name) => {
      if (arg === name) {
        if (i + 1 >= argv.length) throw new Error(`${name} requires a value`);
        i += 1;
        return argv[i];
      }
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
      return undefined;
    };
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    const root = consume("--root");
    if (root !== undefined) {
      options.root = path.resolve(root);
      continue;
    }
    const port = consume("--port");
    if (port !== undefined) {
      const parsed = Number(port);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`invalid --port: ${port}`);
      }
      options.port = parsed;
      continue;
    }
    const host = consume("--host");
    if (host !== undefined) {
      options.host = host;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function htmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { invalid: true };
  let start = match[1] === "" ? null : Number(match[1]);
  let end = match[2] === "" ? null : Number(match[2]);
  if (start === null && end === null) return { invalid: true };
  if (start === null) {
    if (end === 0 || size === 0) return { invalid: true };
    start = Math.max(0, size - end);
    end = size - 1;
  } else {
    if (start >= size) return { invalid: true };
    if (end === null || end >= size) end = size - 1;
    if (end < start) return { invalid: true };
  }
  return { start, end };
}

function sendText(res, status, message) {
  const body = Buffer.from(`${message}\n`, "utf8");
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
  });
  if (res.req && res.req.method === "HEAD") res.end();
  else res.end(body);
}

function listDirectory(res, root, target, urlPath) {
  let entries;
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    sendText(res, 500, "cannot read directory");
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const base = urlPath.endsWith("/") ? urlPath : `${urlPath}/`;
  const rows = entries
    .map((entry) => {
      const suffix = entry.isDirectory() ? "/" : "";
      const name = `${entry.name}${suffix}`;
      const href = `${base}${encodeURIComponent(entry.name)}${suffix}`;
      return `<li><a href="${htmlEscape(href)}">${htmlEscape(name)}</a></li>`;
    })
    .join("\n");
  const html = `<!doctype html><meta charset="utf-8"><title>${htmlEscape(
    urlPath
  )}</title><h1>${htmlEscape(urlPath)}</h1><ul>${rows}</ul>`;
  const body = Buffer.from(html, "utf8");
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
  });
  if (res.req && res.req.method === "HEAD") res.end();
  else res.end(body);
}

function serveFile(req, res, root, target, stat) {
  const size = stat.size;
  const range = parseRange(req.headers.range, size);
  const common = {
    ...CORS_HEADERS,
    "Accept-Ranges": "bytes",
    "Content-Type": contentType(target),
    "Last-Modified": stat.mtime.toUTCString(),
    "Cache-Control": "no-cache",
  };

  if (range && range.invalid) {
    res.writeHead(416, {
      ...common,
      "Content-Range": `bytes */${size}`,
      "Content-Length": 0,
    });
    res.end();
    return 416;
  }

  if (range) {
    const length = range.end - range.start + 1;
    res.writeHead(206, {
      ...common,
      "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
      "Content-Length": length,
    });
    if (req.method === "HEAD") {
      res.end();
      return 206;
    }
    const stream = fs.createReadStream(target, { start: range.start, end: range.end });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    return 206;
  }

  res.writeHead(200, { ...common, "Content-Length": size });
  if (req.method === "HEAD") {
    res.end();
    return 200;
  }
  const stream = fs.createReadStream(target);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
  return 200;
}

function createServer(rootDir) {
  const root = path.resolve(rootDir);
  return http.createServer((req, res) => {
    let status = 0;
    let logPath = req.url;
    const finish = () => {
      if (status) console.log(`${req.method} ${logPath} ${status}`);
    };
    res.on("finish", finish);

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      status = 204;
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      status = 405;
      res.setHeader("Allow", "GET, HEAD, OPTIONS");
      sendText(res, 405, "method not allowed");
      return;
    }

    let parsed;
    try {
      parsed = new URL(req.url, "http://localhost");
    } catch {
      status = 400;
      sendText(res, 400, "bad request");
      return;
    }
    logPath = parsed.pathname;
    let pathname;
    try {
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      status = 400;
      sendText(res, 400, "bad path encoding");
      return;
    }
    if (pathname.includes("\0") || pathname.includes("\\")) {
      status = 403;
      sendText(res, 403, "forbidden");
      return;
    }

    const relative = pathname.replace(/^\/+/, "");
    if (relative.split("/").some((part) => part === ".." || part === ".")) {
      status = 403;
      sendText(res, 403, "forbidden");
      return;
    }
    let target = path.resolve(root, relative);
    const relativeCheck = path.relative(root, target);
    if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
      status = 403;
      sendText(res, 403, "forbidden");
      return;
    }

    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      status = 404;
      sendText(res, 404, "not found");
      return;
    }

    // Refuse symlinks/junctions that resolve outside the served root.
    try {
      const realRoot = fs.realpathSync(root);
      const realTarget = fs.realpathSync(target);
      const realCheck = path.relative(realRoot, realTarget);
      if (realCheck.startsWith("..") || path.isAbsolute(realCheck)) {
        status = 403;
        sendText(res, 403, "forbidden");
        return;
      }
    } catch {
      status = 404;
      sendText(res, 404, "not found");
      return;
    }

    if (stat.isDirectory()) {
      for (const indexName of ["index.html", "index.json"]) {
        const candidate = path.join(target, indexName);
        try {
          const candidateStat = fs.statSync(candidate);
          if (candidateStat.isFile()) {
            target = candidate;
            stat = candidateStat;
            break;
          }
        } catch {
          /* keep looking */
        }
      }
      if (stat.isDirectory()) {
        status = 200;
        listDirectory(res, root, target, pathname);
        return;
      }
    }
    if (!stat.isFile()) {
      status = 404;
      sendText(res, 404, "not found");
      return;
    }
    status = serveFile(req, res, root, target, stat);
  });
}

function printHelp() {
  console.log(`Usage: node release-server.js [--root DIR] [--port 8780] [--host 127.0.0.1]

Defaults:
  --root  parent of this script
  --port  8780
  --host  127.0.0.1  (use 0.0.0.0 for LAN / Android emulator testing)`);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
  if (options.help) {
    printHelp();
    return;
  }
  if (!fs.existsSync(options.root) || !fs.statSync(options.root).isDirectory()) {
    console.error(`error: --root is not a directory: ${options.root}`);
    process.exit(2);
  }
  const server = createServer(options.root);
  server.on("error", (error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
  server.listen(options.port, options.host, () => {
    const address = server.address();
    console.log(
      `GTSP release server listening on http://${address.address}:${address.port} (root ${options.root})`
    );
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  main();
}

module.exports = { createServer, contentType, parseRange };
