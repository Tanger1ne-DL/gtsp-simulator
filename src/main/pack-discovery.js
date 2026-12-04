'use strict';

/**
 * Local resource-pack discovery.
 *
 * Privacy/security rules:
 *  - only enumerates a small set of user-facing folders (app folder, its
 *    distribution parent, Downloads/Desktop/Documents) or a folder explicitly
 *    chosen by the user;
 *  - only looks at *.zip files, and only reads pack.json/pack.sig from them;
 *  - verifies the ECDSA signature before offering a pack;
 *  - never uploads anything and never scans unrelated file contents.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const yauzl = require('yauzl');

const pf = require('./pack-format');

const LIMITS = {
  maxEntriesPerRoot: 4000,
  maxDepth: 3,
  maxZipFiles: 120,
  maxManifestBytes: 4 * 1024 * 1024,
};

const SKIP_DIRS = new Set([
  'node_modules',
  '$recycle.bin',
  'system volume information',
  'windows',
  'winsxs',
  'appdata',
  '.git',
  '.cache',
  'cache',
]);

function isZipName(name) {
  return /\.zip$/i.test(name);
}

function uniqueRoots(roots) {
  const seen = new Set();
  const out = [];
  for (const root of roots) {
    if (!root) continue;
    let resolved;
    try {
      resolved = path.resolve(root);
    } catch {
      continue;
    }
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

function defaultRoots({ app, paths }) {
  const roots = [];
  const push = (value) => { if (value) roots.push(value); };

  const exeDir = path.dirname(process.execPath);
  const exeParent = path.dirname(exeDir);
  const pushDistributionParent = (dir) => {
    if (!dir) return;
    try {
      if (fs.existsSync(path.join(dir, 'ResourcePacks'))) {
        push(dir);
        push(path.join(dir, 'ResourcePacks'));
        push(path.join(dir, 'ResourcePacks', 'Packs'));
      }
    } catch { /* ignore */ }
  };
  push(exeDir);
  push(path.join(exeDir, 'ResourcePacks'));
  push(path.join(exeDir, 'ResourcePacks', 'Packs'));
  pushDistributionParent(exeParent);
  // A portable build lives in <distribution>\\PC; scan the distribution root
  // and the sibling ResourcePacks folder as well.
  if (paths && paths.portableDir) {
    push(paths.portableDir);
    push(path.join(paths.portableDir, 'ResourcePacks'));
    push(path.join(paths.portableDir, 'ResourcePacks', 'Packs'));
    pushDistributionParent(path.dirname(paths.portableDir));
  }
  for (const name of ['downloads', 'desktop', 'documents']) {
    try { push(app.getPath(name)); } catch { /* ignore */ }
  }
  const extra = process.env.GTSP_PACK_SCAN_DIRS;
  if (extra) {
    for (const item of extra.split(path.delimiter)) push(item);
  }
  return uniqueRoots(roots);
}

async function listZipFiles(root, state) {
  const zips = [];
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const current = queue.shift();
    let entries;
    try {
      entries = await fsp.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (state.entries >= LIMITS.maxEntriesPerRoot) return zips;
      state.entries += 1;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth >= LIMITS.maxDepth) continue;
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        queue.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile() && isZipName(entry.name)) {
        state.zipCount += 1;
        if (zips.length < LIMITS.maxZipFiles) zips.push(full);
      }
    }
  }
  return zips;
}

function readZipMember(zipfile, entry) {
  return new Promise((resolve, reject) => {
    if (entry.uncompressedSize > LIMITS.maxManifestBytes) {
      reject(new Error('清单条目过大'));
      return;
    }
    zipfile.openReadStream(entry, (err, stream) => {
      if (err) {
        reject(err);
        return;
      }
      const chunks = [];
      let total = 0;
      stream.on('data', (chunk) => {
        total += chunk.length;
        if (total > LIMITS.maxManifestBytes) {
          stream.destroy(new Error('清单条目过大'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

function readPackMeta(zipPath, publicKey) {
  return new Promise((resolve) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err) {
        resolve(null);
        return;
      }
      let packEntry = null;
      let sigEntry = null;
      let settled = false;
      let seenEntries = 0;
      const done = (value) => {
        if (settled) return;
        settled = true;
        try { zipfile.close(); } catch { /* ignore */ }
        resolve(value);
      };
      zipfile.on('entry', (entry) => {
        seenEntries += 1;
        if (seenEntries > 5000) {
          done(null);
          return;
        }
        if (entry.fileName === 'pack.json') packEntry = entry;
        else if (entry.fileName === 'pack.sig') sigEntry = entry;
        if (packEntry && sigEntry) {
          Promise.all([
            readZipMember(zipfile, packEntry),
            readZipMember(zipfile, sigEntry),
          ]).then(([packBytes, sigBytes]) => {
            try {
              if (!pf.verifySignature(packBytes, sigBytes, publicKey)) {
                done(null);
                return;
              }
              const json = JSON.parse(packBytes.toString('utf8').replace(/^﻿/, ''));
              if (!json || typeof json !== 'object' || !json.packVersion) {
                done(null);
                return;
              }
              done({
                packId: String(json.packId || ''),
                packFormat: Number(json.packFormat) || 1,
                type: json.type === 'delta' ? 'delta' : 'full',
                packVersion: Number(json.packVersion),
                dataVersion: String(json.dataVersion || ''),
                versionLabel: String(json.versionLabel || ''),
                fileCount: Number(json.fileCount) || Object.keys(json.files || {}).length,
              });
            } catch {
              done(null);
            }
          }).catch(() => done(null));
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('end', () => done(null));
      zipfile.on('error', () => done(null));
      zipfile.readEntry();
    });
  });
}

async function inspectCandidates(zipFiles, publicKey) {
  const packs = [];
  for (const zipPath of zipFiles) {
    let stat;
    try {
      stat = await fsp.stat(zipPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size < 1024) continue;
    const meta = await readPackMeta(zipPath, publicKey);
    if (!meta || !Number.isSafeInteger(meta.packVersion) || meta.packVersion <= 0) continue;
    packs.push({
      path: zipPath,
      fileName: path.basename(zipPath),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ...meta,
    });
  }
  packs.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'full' ? -1 : 1;
    if (a.packVersion !== b.packVersion) return b.packVersion - a.packVersion;
    return b.mtimeMs - a.mtimeMs;
  });
  return packs;
}

async function scanRoots({ roots, publicKeyPath }) {
  const publicKey = pf.loadPublicKey(publicKeyPath);
  const existing = [];
  for (const root of uniqueRoots(roots)) {
    try {
      const stat = await fsp.stat(root);
      if (stat.isDirectory()) existing.push(root);
    } catch { /* absent */ }
  }
  const zips = [];
  const seen = new Set();
  const state = { entries: 0, zipCount: 0 };
  for (const root of existing) {
    const found = await listZipFiles(root, state);
    for (const zipPath of found) {
      let key;
      try { key = path.resolve(zipPath).toLowerCase(); } catch { key = zipPath; }
      if (seen.has(key)) continue;
      seen.add(key);
      zips.push(zipPath);
      if (zips.length >= LIMITS.maxZipFiles) break;
    }
    if (zips.length >= LIMITS.maxZipFiles) break;
  }
  const packs = await inspectCandidates(zips, publicKey);
  return {
    roots: existing,
    scannedZips: zips.length,
    packs,
  };
}

async function findLocalPacks({ app, paths }) {
  const result = await scanRoots({
    roots: defaultRoots({ app, paths }),
    publicKeyPath: paths.publicKeyFile,
  });
  return result;
}

async function findPacksInFolder({ folder, paths }) {
  if (typeof folder !== 'string' || !folder) throw new Error('文件夹路径无效');
  const resolved = path.resolve(folder);
  const result = await scanRoots({
    roots: [resolved],
    publicKeyPath: paths.publicKeyFile,
  });
  result.roots = [resolved];
  return result;
}

module.exports = { findLocalPacks, findPacksInFolder, defaultRoots };
