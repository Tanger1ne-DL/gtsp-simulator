'use strict';

/**
 * HTTP(S) helpers: redirect-aware buffer fetch, resumable file download,
 * sibling-signature URL derivation and disk-space checks.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const USER_AGENT = 'GTSP-Electron/1.0';
const MAX_REDIRECTS = 5;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 60000;
const MIN_FREE_MARGIN = 64 * 1024 * 1024;

function friendlyNetworkError(err) {
  const code = err && err.code ? String(err.code) : '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析更新服务器地址';
  if (code === 'ECONNREFUSED') return '无法连接更新服务器';
  if (code === 'ECONNRESET') return '更新服务器连接被重置';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return '连接更新服务器超时';
  if (code && /CERT|TLS|SSL/i.test(code)) return '更新服务器 TLS 证书校验失败';
  return err && err.message ? err.message : '网络请求失败';
}

function checkRemoteUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error('更新地址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`不支持的地址协议: ${url.protocol}`);
  }
  return url;
}

function resolveRemoteUrl(base, reference) {
  if (!reference || !String(reference).trim()) throw new Error('更新地址为空');
  let url;
  try {
    url = new URL(String(reference).trim(), base);
  } catch {
    throw new Error(`更新地址无效: ${reference}`);
  }
  return checkRemoteUrl(url.toString()).toString();
}

function normalizeIndexUrl(value) {
  const url = checkRemoteUrl(value);
  if (url.pathname.endsWith('/')) {
    url.pathname += 'index.json';
  } else if (!/\.json$/i.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/index.json`;
  }
  return url.toString();
}

/** index.json -> index.sig, preserving a query string. */
function siblingSignatureUrl(value) {
  const url = checkRemoteUrl(value);
  const original = url.toString();
  let clean = original;
  let suffix = '';
  const queryIndex = clean.indexOf('?');
  if (queryIndex >= 0) {
    suffix = clean.slice(queryIndex);
    clean = clean.slice(0, queryIndex);
  }
  const hashIndex = clean.indexOf('#');
  if (hashIndex >= 0) clean = clean.slice(0, hashIndex);
  if (/\.json$/i.test(clean)) clean = `${clean.slice(0, -5)}.sig`;
  else clean = `${clean}.sig`;
  return clean + suffix;
}

function requestOnce(url, { method = 'GET', headers = {}, timeoutMs = IDLE_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = checkRemoteUrl(url);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(parsed, {
      method,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        ...headers,
      },
    }, (res) => {
      res.setTimeout(timeoutMs, () => res.destroy(new Error('读取更新数据超时')));
      resolve({ req, res, url: parsed });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('连接更新服务器超时')));
    req.on('error', (err) => reject(new Error(friendlyNetworkError(err))));
    req.end();
  });
}

async function openFollowingRedirects(url, { method = 'GET', headers = {}, timeoutMs = IDLE_TIMEOUT_MS } = {}) {
  let current = url;
  for (let i = 0; i <= MAX_REDIRECTS; i += 1) {
    const { req, res, url: parsed } = await requestOnce(current, { method, headers, timeoutMs });
    const status = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = res.headers.location;
      res.resume();
      req.destroy();
      if (!location) throw new Error('更新服务器重定向缺少 Location');
      current = resolveRemoteUrl(parsed.toString(), location);
      continue;
    }
    return { req, res, url: current };
  }
  throw new Error('更新地址重定向次数过多');
}

function readStreamLimited(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(err);
    };
    stream.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new Error('更新服务器响应超过大小限制'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (err) => fail(new Error(`读取更新数据失败: ${err.message}`)));
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

async function fetchBuffer(url, { maxBytes = 4 * 1024 * 1024, timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  const { req, res } = await openFollowingRedirects(url, { timeoutMs });
  try {
    const status = res.statusCode || 0;
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error('更新服务器响应超过大小限制');
    return await readStreamLimited(res, maxBytes);
  } finally {
    req.destroy();
  }
}

async function fetchJson(url, { maxBytes = 4 * 1024 * 1024, timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  const buffer = await fetchBuffer(url, { maxBytes, timeoutMs });
  try {
    return { buffer, json: JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')) };
  } catch {
    throw new Error('更新服务器返回了非 JSON 响应');
  }
}

async function getDiskFree(dir) {
  try {
    const stat = await fsp.statfs(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

async function checkDiskSpace(dir, requiredBytes) {
  const free = await getDiskFree(dir);
  if (free == null) return { ok: true, free: null, required: requiredBytes };
  return { ok: free >= requiredBytes + MIN_FREE_MARGIN, free, required: requiredBytes + MIN_FREE_MARGIN };
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Download to `destPath` using `destPath.part` for resume. Verifies expected
 * size and SHA-256, then atomically renames the part file into place.
 */
async function downloadToFile(url, destPath, options = {}) {
  const {
    expectedSize = 0,
    sha256 = '',
    onProgress = null,
    timeoutMs = IDLE_TIMEOUT_MS,
    signal = null,
    expectedSha256 = '',
  } = options;
  const expectedHash = String(sha256 || expectedSha256 || '').toLowerCase();
  const expectedBytes = Number(expectedSize) > 0 ? Number(expectedSize) : 0;

  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  let existing = 0;
  try {
    const stat = await fsp.stat(partPath);
    if (stat.isFile()) existing = stat.size;
  } catch {
    existing = 0;
  }

  if (expectedBytes > 0) {
    const disk = await checkDiskSpace(path.dirname(destPath), Math.max(0, expectedBytes - existing));
    if (!disk.ok) {
      throw new Error(`磁盘空间不足：需要 ${formatBytes(disk.required)}，可用 ${formatBytes(disk.free)}`);
    }
  }

  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      const result = await downloadAttempt(url, partPath, {
        existing,
        expectedBytes,
        onProgress,
        timeoutMs,
        signal,
      });
      break;
    } catch (err) {
      if (err && err.code === 'GTSP_RESTART_RANGE' && attempt < 2) {
        existing = 0;
        continue;
      }
      throw err;
    }
  }

  const size = (await fsp.stat(partPath)).size;
  if (expectedBytes > 0 && size !== expectedBytes) {
    await safeUnlink(partPath);
    throw new Error(`下载文件大小不一致（${size}/${expectedBytes} 字节）`);
  }
  const actualHash = await sha256File(partPath);
  if (expectedHash && actualHash.toLowerCase() !== expectedHash) {
    await safeUnlink(partPath);
    throw new Error('下载文件 SHA-256 校验失败');
  }
  await safeUnlink(destPath);
  await fsp.rename(partPath, destPath);
  return { path: destPath, size, sha256: actualHash };
}

function downloadAttempt(url, partPath, { existing, expectedBytes, onProgress, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let res = null;
    let out = null;
    let written = existing;
    let total = expectedBytes;

    const fail = (err, keepPart = true) => {
      if (settled) return;
      settled = true;
      try {
        if (res) res.destroy();
      } catch {
        /* ignore */
      }
      try {
        if (req) req.destroy();
      } catch {
        /* ignore */
      }
      if (out) {
        try {
          out.destroy();
        } catch {
          /* ignore */
        }
      }
      if (!keepPart) {
        safeUnlink(partPath)
          .then(() => reject(err))
          .catch(() => reject(err));
      } else {
        reject(err);
      }
    };

    const begin = async (currentUrl, redirects) => {
      try {
        const headers = {};
        if (existing > 0) headers.Range = `bytes=${existing}-`;
        const result = await openFollowingRedirects(currentUrl, { headers, timeoutMs });
        req = result.req;
        res = result.res;
        const status = res.statusCode || 0;

        if (status === 416 && existing > 0) {
          res.resume();
          fail(Object.assign(new Error('断点续传位置无效'), { code: 'GTSP_RESTART_RANGE' }), false);
          return;
        }
        if (status !== 200 && status !== 206) {
          fail(new Error(`下载失败：HTTP ${status}`), false);
          return;
        }

        let start = 0;
        if (status === 206) {
          if (existing <= 0) {
            fail(new Error('服务器返回了意外的部分内容'), false);
            return;
          }
          const contentRange = String(res.headers['content-range'] || '');
          const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange);
          if (!match || Number(match[1]) !== existing) {
            fail(new Error('服务器返回的断点范围与本地文件不一致'), false);
            return;
          }
          start = existing;
          if (match[3] !== '*') total = Number(match[3]);
        } else {
          start = 0;
          const contentLength = Number(res.headers['content-length']);
          if (Number.isFinite(contentLength) && contentLength >= 0) total = contentLength;
        }

        if (status === 200 && existing > 0) {
          // Server ignored Range; restart from scratch.
          existing = 0;
          written = 0;
          start = 0;
        }
        if (expectedBytes > 0 && total > 0 && total !== expectedBytes) {
          fail(new Error(`服务器返回的大小与清单不一致（${total}/${expectedBytes} 字节）`), false);
          return;
        }

        out = fs.createWriteStream(partPath, { flags: written > 0 ? 'a' : 'w', mode: 0o644 });
        let lastReport = 0;
        const report = (force) => {
          const now = Date.now();
          if (onProgress && (force || now - lastReport >= 120)) {
            lastReport = now;
            const percent = total > 0 ? Math.min(100, (written / total) * 100) : 0;
            onProgress({ received: written, total, percent });
          }
        };
        if (written > 0) report(true);

        res.on('data', (chunk) => {
          written += chunk.length;
          if (expectedBytes > 0 && written > expectedBytes) {
            fail(new Error('下载数据超过清单大小'), false);
          } else {
            report(false);
          }
        });
        res.on('error', (err) => fail(new Error(`下载中断：${friendlyNetworkError(err)}`), true));
        res.on('aborted', () => fail(new Error('下载连接中断'), true));
        out.on('error', (err) => fail(new Error(`写入下载文件失败: ${err.message}`), false));
        out.on('finish', () => {
          if (settled) return;
          settled = true;
          report(true);
          resolve({ received: written, total });
        });
        res.pipe(out);

        if (signal) {
          if (signal.aborted) fail(new Error('下载已取消'), true);
          else signal.addEventListener('abort', () => fail(new Error('下载已取消'), true), { once: true });
        }
      } catch (err) {
        fail(err, true);
      }
    };

    begin(url, 0).catch((err) => fail(err, true));
  });
}

async function safeUnlink(file) {
  try {
    await fsp.unlink(file);
  } catch {
    /* absent */
  }
}

module.exports = {
  USER_AGENT,
  checkRemoteUrl,
  resolveRemoteUrl,
  normalizeIndexUrl,
  siblingSignatureUrl,
  fetchBuffer,
  fetchJson,
  downloadToFile,
  checkDiskSpace,
  formatBytes,
  sha256File,
};
