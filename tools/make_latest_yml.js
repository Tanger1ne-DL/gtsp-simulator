#!/usr/bin/env node
'use strict';

/**
 * Generate an electron-updater latest.yml for a Windows NSIS installer.
 *
 * Usage:
 *   node tools/make_latest_yml.js <installer.exe> <version> [output.yml]
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const [, , installerArg, versionArg, outputArg] = process.argv;
if (!installerArg || !versionArg) {
  console.error('Usage: node tools/make_latest_yml.js <installer.exe> <version> [output.yml]');
  process.exit(2);
}
const installer = path.resolve(installerArg);
const version = String(versionArg);
if (!fs.existsSync(installer)) {
  console.error(`installer not found: ${installer}`);
  process.exit(1);
}
const data = fs.readFileSync(installer);
const sha512 = crypto.createHash('sha512').update(data).digest('base64');
const size = data.length;
const blockMap = `${installer}.blockmap`;
const hasBlockMap = fs.existsSync(blockMap);
const blockMapSize = hasBlockMap ? fs.statSync(blockMap).size : 0;
const base = path.basename(installer);
const lines = [
  `version: ${version}`,
  'files:',
  `  - url: ${base}`,
  `    sha512: ${sha512}`,
  `    size: ${size}`,
];
if (hasBlockMap) lines.push(`    blockMapSize: ${blockMapSize}`);
lines.push(
  `path: ${base}`,
  `sha512: ${sha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  '',
);
const out = path.resolve(outputArg || path.join(path.dirname(installer), 'latest.yml'));
fs.writeFileSync(out, lines.join('\n'), 'utf8');
console.log(`wrote ${out} (${size} bytes, sha512 ${sha512.slice(0, 20)}...)`);
