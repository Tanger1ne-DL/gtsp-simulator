'use strict';

/**
 * Safe zip extraction built on yauzl.
 *
 * Security properties:
 *  - rejects absolute paths, backslashes, drive letters, `.`/`..`,
 *    ADS/control characters and Windows reserved names;
 *  - rejects symlinks and non-regular entries;
 *  - rejects duplicate paths, including case-insensitive duplicates;
 *  - caps entry count, per-entry size, total size and compression ratio;
 *  - refuses to overwrite existing files (`wx`);
 *  - verifies the decompressed byte count.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const yauzl = require('yauzl');

const { normalizePackPath } = require('./pack-format');

const LIMITS = {
  maxEntries: 20000,
  maxEntrySize: 512 * 1024 * 1024,
  maxTotalSize: 1536 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxPathLength: 512,
};

function unixFileType(externalFileAttributes) {
  return (externalFileAttributes >>> 16) & 0xf000;
}

function validateZipEntryName(fileName, isDirectory) {
  if (typeof fileName !== 'string' || !fileName) throw new Error('压缩包包含空文件名');
  if (fileName.length > LIMITS.maxPathLength) throw new Error(`压缩包路径过长: ${fileName}`);
  if (fileName.includes('\0')) throw new Error('压缩包路径包含 NUL 字符');
  const raw = isDirectory ? fileName.replace(/\/+$/, '') : fileName;
  if (!raw) {
    // Root directory entry ("/") is not acceptable.
    throw new Error('压缩包包含非法根目录条目');
  }
  return normalizePackPath(raw);
}

async function extractZip(zipPath, destDir, options = {}) {
  const limits = { ...LIMITS, ...options };
  const root = path.resolve(destDir);
  await fsp.mkdir(root, { recursive: true });

  return new Promise((resolve, reject) => {
    let settled = false;
    let zipfile = null;
    let entryCount = 0;
    let totalBytes = 0;
    let directoryCount = 0;
    const files = [];
    const seen = new Map();

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        if (zipfile) zipfile.close();
      } catch {
        /* ignore */
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const next = () => {
      if (settled) return;
      try {
        zipfile.readEntry();
      } catch (err) {
        fail(err);
      }
    };

    yauzl.open(zipPath, {
      lazyEntries: true,
      autoClose: true,
      decodeStrings: true,
      strictFileNames: false,
      validateEntrySizes: true,
    }, (openErr, opened) => {
      if (openErr) {
        fail(new Error(`无法打开资源包压缩文件: ${openErr.message}`));
        return;
      }
      zipfile = opened;
      const declaredEntries = Number(zipfile.entryCount) || 0;
      if (declaredEntries > limits.maxEntries) {
        fail(new Error(`压缩包条目过多（${declaredEntries}）`));
        return;
      }

      zipfile.on('error', (err) => fail(new Error(`压缩包损坏: ${err.message}`)));
      zipfile.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ files, directoryCount, totalBytes });
      });

      zipfile.on('entry', (entry) => {
        handleEntry(entry).then(next, fail);
      });

      next();
    });

    async function handleEntry(entry) {
      entryCount += 1;
      if (entryCount > limits.maxEntries) throw new Error('压缩包条目过多');

      if (entry.generalPurposeBitFlag & 0x1) throw new Error(`压缩包包含加密条目: ${entry.fileName}`);

      const isDirectory = /\/$/.test(entry.fileName) || unixFileType(entry.externalFileAttributes) === 0x4000;
      const normalized = validateZipEntryName(entry.fileName, isDirectory);
      const lower = normalized.toLowerCase();
      if (seen.has(lower)) throw new Error(`压缩包包含重复路径: ${normalized}`);
      seen.set(lower, normalized);

      const fileType = unixFileType(entry.externalFileAttributes);
      if (fileType === 0xa000) throw new Error(`压缩包包含符号链接: ${normalized}`);
      if (fileType !== 0 && fileType !== 0x8000 && fileType !== 0x4000) {
        throw new Error(`压缩包包含不支持的条目类型: ${normalized}`);
      }
      if (isDirectory) {
        if (entry.uncompressedSize !== 0) throw new Error(`目录条目大小异常: ${normalized}`);
        if (entry.compressionMethod !== 0) throw new Error(`目录条目压缩方式异常: ${normalized}`);
        directoryCount += 1;
        await fsp.mkdir(path.join(root, ...normalized.split('/')), { recursive: true });
        return;
      }

      if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
        throw new Error(`不支持的压缩方式 ${entry.compressionMethod}: ${normalized}`);
      }
      const size = Number(entry.uncompressedSize);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`压缩包条目大小无效: ${normalized}`);
      if (size > limits.maxEntrySize) throw new Error(`压缩包条目过大: ${normalized}`);
      totalBytes += size;
      if (totalBytes > limits.maxTotalSize) throw new Error('压缩包解压后总大小超过限制');

      const compressed = Number(entry.compressedSize);
      if (size > 0 && compressed === 0) throw new Error(`压缩包条目压缩大小异常: ${normalized}`);
      if (size > 1024 * 1024 && compressed > 0 && size / compressed > limits.maxCompressionRatio) {
        throw new Error(`压缩包条目压缩比异常: ${normalized}`);
      }

      const target = path.join(root, ...normalized.split('/'));
      const relative = path.relative(root, target);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`压缩包路径越界: ${normalized}`);
      }
      await fsp.mkdir(path.dirname(target), { recursive: true });

      const hash = crypto.createHash('sha256');
      let written = 0;
      await new Promise((resolveStream, rejectStream) => {
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr) {
            rejectStream(new Error(`读取压缩包条目失败 ${normalized}: ${streamErr.message}`));
            return;
          }
          const out = fs.createWriteStream(target, { flags: 'wx', mode: 0o644 });
          let done = false;
          const finish = (err) => {
            if (done) return;
            done = true;
            if (err) {
              readStream.destroy();
              out.destroy();
              rejectStream(err);
            } else {
              resolveStream();
            }
          };
          readStream.on('data', (chunk) => {
            written += chunk.length;
            hash.update(chunk);
          });
          readStream.on('error', (err) => finish(new Error(`解压失败 ${normalized}: ${err.message}`)));
          out.on('error', (err) => finish(new Error(`写入资源包文件失败 ${normalized}: ${err.message}`)));
          out.on('finish', () => finish(null));
          readStream.pipe(out);
        });
      });

      if (written !== size) throw new Error(`解压后大小不一致: ${normalized}`);
      files.push({ path: normalized, size, sha256: hash.digest('hex') });
    }
  });
}

module.exports = { extractZip, LIMITS };
