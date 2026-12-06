'use strict';

/**
 * GTSP local static server.
 *
 * - Serves only an allowlist of code files from GTSP_CODE_ROOT.
 * - Serves /data.json, /data.js and /assets/* from the active resource-pack
 *   layer map in <GTSP_RUNTIME_ROOT>/effective.json.
 * - Binds 127.0.0.1 only, validates the Host header, sets security headers and
 *   never exposes a state-changing endpoint.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const http = require('node:http');
const path = require('node:path');

const PORT = (() => {
  const value = Number(process.env.GTSP_PORT || 18765);
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : 18765;
})();

const CODE_ROOT = process.env.GTSP_CODE_ROOT ? path.resolve(process.env.GTSP_CODE_ROOT) : '';
const RUNTIME_ROOT = process.env.GTSP_RUNTIME_ROOT ? path.resolve(process.env.GTSP_RUNTIME_ROOT) : '';
const EFFECTIVE_FILE = path.join(RUNTIME_ROOT, 'effective.json');
const PACKS_DIR = path.join(RUNTIME_ROOT, 'packs');
const CONTENT_KEY_FILE = path.join(CODE_ROOT, 'pack-key.bin');
const CONTENT_KEY_XOR = 0xA7;
let contentKeyCache = null;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const CODE_ALLOWLIST = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/setup.html', 'setup.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
  ['/data-loader.js', 'data-loader.js'],
  ['/native-bridge.js', 'native-bridge.js'],
  ['/shell-ui.js', 'shell-ui.js'],
  ['/pack-notice.js', 'pack-notice.js'],
  ['/pack-share.js', 'pack-share.js'],
  ['/pack-ui.css', 'pack-ui.css'],
  ['/setup.js', 'setup.js'],
  ['/error.html', 'error.html'],
  ['/default-config.json', 'default-config.json'],
  ['/pack-share.json', 'pack-share.json'],
  ['/pack-public.pem', 'pack-public.pem'],
  ['/favicon.ico', 'favicon.ico'],
  ['/favicon.png', 'favicon.png'],
  ['/favicon.svg', 'favicon.svg'],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pem': 'application/x-pem-file; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' https:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

let effectiveCache = null;
let effectiveStamp = '';

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  if (level === 'ERROR' || level === 'WARN') console.error(line);
  else console.log(line);
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  if (res.req && res.req.method === 'HEAD') res.end();
  else res.end(body);
}

function setSecurityHeaders(res, isHtml) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-cache');
  if (isHtml) res.setHeader('Content-Security-Policy', CSP);
}

function mimeFor(file) {
  return MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function safeDecodePath(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  if (!pathname.startsWith('/')) return null;
  const segments = pathname.split('/').slice(1);
  for (const segment of segments) {
    if (segment === '.' || segment === '..') return null;
  }
  return pathname;
}

function isSafePackPath(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return false;
  if (value.includes('\0') || value.includes('\\')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  const parts = value.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false;
    if (/[<>:"|?*\u0000-\u001f]/.test(part)) return false;
  }
  return true;
}

function isSafeLayer(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 96
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
    && !value.includes('..');
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function loadEffective() {
  let stat;
  try {
    stat = await fsp.stat(EFFECTIVE_FILE);
  } catch {
    effectiveCache = null;
    effectiveStamp = '';
    return null;
  }
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  if (effectiveCache && effectiveStamp === stamp) return effectiveCache;
  try {
    const raw = await fsp.readFile(EFFECTIVE_FILE, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const files = parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object'
      ? parsed.files
      : parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object'
        ? parsed.entries
        : null;
    if (!files) throw new Error('missing files map');
    const layers = parsed && Array.isArray(parsed.layers) ? parsed.layers : [];
    effectiveCache = { files, layers };
    effectiveStamp = stamp;
    return effectiveCache;
  } catch (err) {
    log('WARN', `effective.json invalid: ${err.message}`);
    effectiveCache = null;
    effectiveStamp = '';
    return null;
  }
}

function entryLayer(entry, layers) {
  if (entry && typeof entry === 'object') {
    if (entry.layer) return entry.layer;
    if (entry.packLayer) return entry.packLayer;
  }
  // Tolerance for early fixtures that only used one flat layer.
  if (Array.isArray(layers) && layers.length === 1) return layers[0];
  return '';
}

function entrySha(entry) {
  if (typeof entry === 'string') return entry.toLowerCase();
  if (!entry || typeof entry !== 'object') return '';
  const sha = entry.sha256 || entry.sha || entry.hash || '';
  return String(sha).toLowerCase();
}

function entrySize(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const n = Number(entry.size);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function contentKey() {
  if (contentKeyCache) return contentKeyCache;
  let raw;
  try {
    raw = fs.readFileSync(CONTENT_KEY_FILE);
  } catch {
    throw new Error('缺少资源包内容密钥 pack-key.bin');
  }
  if (raw.length !== 32) throw new Error('资源包内容密钥长度无效');
  const key = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) key[i] = raw[i] ^ CONTENT_KEY_XOR;
  contentKeyCache = key;
  return key;
}

function decryptPayload(encrypted, entry) {
  if (!entry || !entry.encSize) return encrypted;
  const expectedEncSize = Number(entry.encSize);
  const expectedEncSha = String(entry.encSha256 || '').toLowerCase();
  if (!Number.isSafeInteger(expectedEncSize) || encrypted.length !== expectedEncSize) {
    throw new Error('资源包密文大小不一致');
  }
  if (expectedEncSha && crypto.createHash('sha256').update(encrypted).digest('hex') !== expectedEncSha) {
    throw new Error('资源包密文 SHA-256 不一致');
  }
  if (encrypted.length < 28) throw new Error('资源包密文过短');
  const nonce = encrypted.subarray(0, 12);
  const tag = encrypted.subarray(encrypted.length - 16);
  const ciphertext = encrypted.subarray(12, encrypted.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', contentKey(), nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

async function serveFileFromLayer(req, res, packPath, entry, layers) {
  const layer = entryLayer(entry, layers);
  if (!isSafeLayer(layer)) {
    sendText(res, 404, 'Not found');
    return;
  }
  if (!isSafePackPath(packPath)) {
    sendText(res, 404, 'Not found');
    return;
  }
  const layerRoot = path.join(PACKS_DIR, layer);
  const file = path.join(layerRoot, ...packPath.split('/'));
  if (!isInside(layerRoot, file)) {
    sendText(res, 404, 'Not found');
    return;
  }

  let stat;
  try {
    stat = await fsp.lstat(file);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    sendText(res, 404, 'Not found');
    return;
  }

  let body;
  try {
    const encrypted = await fsp.readFile(file);
    body = decryptPayload(encrypted, entry);
  } catch (err) {
    log('ERROR', `pack decrypt failed ${layer}/${packPath}: ${err.message}`);
    sendText(res, 500, '资源文件解密失败');
    return;
  }
  const expectedSize = entrySize(entry);
  if (expectedSize != null && body.length !== expectedSize) {
    log('ERROR', `pack file size mismatch: ${layer}/${packPath}`);
    sendText(res, 500, '资源文件校验失败');
    return;
  }
  const expectedSha = entrySha(entry);
  if (expectedSha && crypto.createHash('sha256').update(body).digest('hex') !== expectedSha) {
    log('ERROR', `pack file hash mismatch: ${layer}/${packPath}`);
    sendText(res, 500, '资源文件校验失败');
    return;
  }

  const sha = expectedSha;
  const etag = sha ? `"${sha}"` : `"s-${body.length.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  setSecurityHeaders(res, /\.html?$/i.test(file));
  // Keep decrypted pack bytes out of Chromium's on-disk HTTP cache. The file is
  // re-read and decrypted per request; the UI is a single-page document, so the
  // cost stays local and bounded.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', mimeFor(file));
  res.setHeader('Content-Length', body.length);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] && String(req.headers['if-none-match']).includes(etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.end();
    return;
  }
  res.statusCode = 200;
  res.end(body);
}

async function serveCodeFile(req, res, relativeName) {
  const file = path.join(CODE_ROOT, relativeName);
  if (!isInside(CODE_ROOT, file)) {
    sendText(res, 404, 'Not found');
    return;
  }
  let stat;
  try {
    stat = await fsp.lstat(file);
  } catch {
    sendText(res, 404, 'Not found');
    return;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    sendText(res, 404, 'Not found');
    return;
  }

  const etag = `"c-${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  setSecurityHeaders(res, /\.html?$/i.test(file));
  res.setHeader('Content-Type', mimeFor(file));
  res.setHeader('Content-Length', stat.size);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] && String(req.headers['if-none-match']).includes(etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.end();
    return;
  }
  res.statusCode = 200;
  const stream = fs.createReadStream(file);
  stream.on('error', (err) => {
    log('ERROR', `read failed ${relativeName}: ${err.message}`);
    res.destroy(err);
  });
  stream.pipe(res);
}

async function handleRequest(req, res) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    sendText(res, 400, 'Bad Host');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }

  const pathname = safeDecodePath(req.url || '/');
  if (pathname == null) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (pathname === '/healthz') {
    const body = JSON.stringify({
      ok: true,
      service: 'gtsp-local-server',
      pid: process.pid,
      port: PORT,
      uptime: Math.round(process.uptime()),
      hasEffective: !!effectiveCache,
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
    return;
  }

  if (CODE_ALLOWLIST.has(pathname)) {
    await serveCodeFile(req, res, CODE_ALLOWLIST.get(pathname));
    return;
  }

  let packPath = null;
  if (pathname === '/data.json') packPath = 'data.json';
  else if (pathname === '/data.js') packPath = 'data.js';
  else if (pathname.startsWith('/assets/')) packPath = pathname.slice(1);

  if (packPath) {
    const effective = await loadEffective();
    if (!effective) {
      sendText(res, 404, 'Not found');
      return;
    }
    const entry = effective.files[packPath];
    if (!entry) {
      sendText(res, 404, 'Not found');
      return;
    }
    await serveFileFromLayer(req, res, packPath, entry, effective.layers);
    return;
  }

  sendText(res, 404, 'Not found');
}

if (!CODE_ROOT || !fs.existsSync(CODE_ROOT)) {
  log('ERROR', `GTSP_CODE_ROOT is missing or invalid: ${process.env.GTSP_CODE_ROOT || ''}`);
  process.exit(1);
}
if (!RUNTIME_ROOT || !fs.existsSync(RUNTIME_ROOT)) {
  log('ERROR', `GTSP_RUNTIME_ROOT is missing or invalid: ${process.env.GTSP_RUNTIME_ROOT || ''}`);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    log('ERROR', `request failed ${req.method} ${req.url}: ${err && err.stack ? err.stack : err}`);
    if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
    else res.destroy();
  });
});

server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 100;

server.on('clientError', (err, socket) => {
  if (socket && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

server.on('error', (err) => {
  log('ERROR', `server error: ${err.message}`);
  if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES' || err.code === 'EPERM')) {
    process.exit(1);
  }
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => {
  log('INFO', `GTSP local server listening on http://127.0.0.1:${PORT} codeRoot=${CODE_ROOT}`);
});

function shutdown(signal) {
  log('INFO', `shutting down (${signal})`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  log('ERROR', `uncaught exception: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  log('ERROR', `unhandled rejection: ${err && err.stack ? err.stack : err}`);
});
