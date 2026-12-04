#!/usr/bin/env node
'use strict';

/**
 * Fail the build if a code package contains game data/assets or a resource
 * pack. The AES content key (web/pack-key.bin) is allowed.
 *
 * Usage: node tools/check_code_only.js [--dist-root dist] [--apk path]
 */
const fs = require('node:fs');
const path = require('node:path');
const yauzl = require('yauzl');

const repo = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const distRoot = path.resolve(argValue('--dist-root', path.join(repo, 'dist')));
const explicitApk = argValue('--apk', '');
const violations = [];

function isGameContent(rel) {
  const norm = rel.replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  const base = path.posix.basename(lower);
  if (base === 'data.json' || base === 'data.js') return true;
  if (lower === 'assets' || lower.startsWith('assets/') || lower.includes('/assets/')) return true;
  if (/\.(apk|aab|zip)$/i.test(lower)) return true;
  return false;
}

function walk(root, relBase = '') {
  if (!fs.existsSync(root)) return;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(abs, rel);
    else if (isGameContent(rel)) violations.push(rel);
  }
}

function checkAsar(asarPath) {
  if (!fs.existsSync(asarPath)) return;
  let listPackage;
  try {
    ({ listPackage } = require('@electron/asar'));
  } catch {
    return;
  }
  for (const rel of listPackage(asarPath)) {
    if (isGameContent(rel)) violations.push(`${path.basename(path.dirname(asarPath))}/${rel}`);
  }
}

function scanApk(file) {
  return new Promise((resolve) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) {
        violations.push(`${file}: cannot open (${err.message})`);
        resolve();
        return;
      }
      zip.on('entry', (entry) => {
        const name = entry.fileName;
        if (name === 'assets/web/data.json' || name === 'assets/web/data.js'
            || name.startsWith('assets/web/assets/')
            || /\.(apk|zip)$/i.test(name)) {
          violations.push(`${path.basename(file)}: ${name}`);
        }
        zip.readEntry();
      });
      zip.on('end', resolve);
      zip.on('error', (e) => {
        violations.push(`${file}: ${e.message}`);
        resolve();
      });
      zip.readEntry();
    });
  });
}

(async () => {
  for (const unpacked of ['win-unpacked', 'win-arm64-unpacked', 'win-ia32-unpacked']) {
    const resources = path.join(distRoot, unpacked, 'resources');
    if (!fs.existsSync(resources)) continue;
    checkAsar(path.join(resources, 'app.asar'));
    walk(path.join(resources, 'web'), `${unpacked}/resources/web`);
    walk(path.join(resources, 'server'), `${unpacked}/resources/server`);
  }

  let apks = [];
  if (explicitApk) apks = [path.resolve(explicitApk)];
  else {
    const androidDir = path.join(repo, 'android');
    if (fs.existsSync(androidDir)) {
      apks = fs.readdirSync(androidDir)
        .filter((n) => n.toLowerCase().endsWith('.apk'))
        .map((n) => path.join(androidDir, n));
    }
  }
  for (const apk of apks) await scanApk(apk);

  if (violations.length) {
    console.error('Code-only check FAILED: game data/assets or packs found:');
    for (const v of violations) console.error('  - ' + v);
    process.exit(1);
  }
  console.log('Code-only check passed: no game data/assets or packs in code package.');
})();
