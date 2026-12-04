#!/usr/bin/env node
'use strict';

/**
 * Fail PC packaging when the AES content key is missing, malformed, or does not
 * match GTSP_PACK_CONTENT_KEY (base64 raw key, as injected by CI).
 *
 * A build without web/pack-key.bin starts but cannot decrypt resource packs.
 */
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const keyPath = path.join(repo, 'web', 'pack-key.bin');
const XOR = 0xa7;

if (!fs.existsSync(keyPath)) {
  console.error(
    'Packaging blocked: web/pack-key.bin is missing.\n' +
    'Inject the AES content key (XOR 0xA7) or run a development-only build with a test key.\n' +
    'CI: set GTSP_PACK_CONTENT_KEY to the base64-encoded raw 32-byte key.',
  );
  process.exit(1);
}
const masked = fs.readFileSync(keyPath);
if (masked.length !== 32) {
  console.error(`Packaging blocked: web/pack-key.bin must be 32 bytes, got ${masked.length}.`);
  process.exit(1);
}
const raw = Buffer.from(masked.map((b) => b ^ XOR));

const injected = process.env.GTSP_PACK_CONTENT_KEY;
if (injected) {
  const expected = Buffer.from(injected.trim(), 'base64');
  if (expected.length !== 32 || !expected.equals(raw)) {
    console.error('Packaging blocked: web/pack-key.bin does not match GTSP_PACK_CONTENT_KEY.');
    process.exit(1);
  }
}
console.log('Pack key OK (32 bytes).');
