"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SERVER = path.resolve(__dirname, "..", "tools", "release-server.js");

function startServer(root) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [SERVER, "--root", root, "--port", "0", "--host", "127.0.0.1"],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }
    );
    let settled = false;
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`server did not start\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]), stderr: () => stderr });
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited before listening (code ${code})\n${stderr}`));
    });
  });
}

function rawGet(base, rawPath) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(base);
    const request = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: rawPath,
        method: "GET",
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      }
    );
    request.on("error", reject);
    request.end();
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

test("release server Range, CORS, MIME and traversal safety", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gtsp-release-server-"));
  const { child, port } = await (async () => {
    fs.mkdirSync(path.join(root, "Packs"), { recursive: true });
    fs.writeFileSync(path.join(root, "Packs", "a.zip"), "0123456789");
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify({ schemaVersion: 1 }));
    fs.writeFileSync(path.join(root, "setup.exe"), "exe");
    fs.writeFileSync(path.join(root, "app.apk"), "apk");
    fs.writeFileSync(path.join(root, "latest.yml"), "version: 1.0.0\n");
    fs.writeFileSync(path.join(root, "pack.sig"), "{}");
    return startServer(root);
  })();

  try {
    const base = `http://127.0.0.1:${port}`;

    const partial = await fetch(`${base}/Packs/a.zip`, {
      headers: { Range: "bytes=2-5" },
    });
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), "2345");
    assert.equal(partial.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(partial.headers.get("accept-ranges"), "bytes");
    assert.equal(partial.headers.get("access-control-allow-origin"), "*");

    const suffix = await fetch(`${base}/Packs/a.zip`, {
      headers: { Range: "bytes=-3" },
    });
    assert.equal(suffix.status, 206);
    assert.equal(await suffix.text(), "789");

    const full = await fetch(`${base}/Packs/a.zip`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "application/zip");
    assert.equal(await full.text(), "0123456789");

    const head = await fetch(`${base}/Packs/a.zip`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), "10");
    assert.equal(await head.text(), "");

    const invalid = await fetch(`${base}/Packs/a.zip`, {
      headers: { Range: "bytes=20-30" },
    });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), "bytes */10");

    const preflight = await fetch(`${base}/Packs/a.zip`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

    const post = await fetch(`${base}/Packs/a.zip`, { method: "POST" });
    assert.equal(post.status, 405);

    const mimeExpectations = [
      ["/setup.exe", /^application\/vnd\.microsoft\.portable-executable/],
      ["/app.apk", /^application\/vnd\.android\.package-archive/],
      ["/latest.yml", /^text\/yaml/],
      ["/index.json", /^application\/json/],
      ["/pack.sig", /^application\/json/],
    ];
    for (const [route, pattern] of mimeExpectations) {
      const response = await fetch(`${base}${route}`);
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get("content-type") || "", pattern, route);
    }

    const rootIndex = await fetch(`${base}/`);
    assert.equal(rootIndex.status, 200);
    assert.match(rootIndex.headers.get("content-type") || "", /^application\/json/);

    // Use raw HTTP paths so the client does not normalise dot segments away.
    // WHATWG URL parsing may collapse encoded dot segments inside the server;
    // either way the request must never escape the served root (403 or 404).
    const dotTraversal = await rawGet(base, "/%2e%2e/%2e%2e/Windows/win.ini");
    assert.ok([403, 404].includes(dotTraversal), `unexpected ${dotTraversal}`);
    assert.equal(
      await rawGet(base, "/%5C..%5CWindows%5Cwin.ini"),
      403
    );
    assert.equal(await rawGet(base, "/..%5C..%5CWindows%5Cwin.ini"), 403);
    const missing = await fetch(`${base}/nope.zip`);
    assert.equal(missing.status, 404);
  } finally {
    await stopServer(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
