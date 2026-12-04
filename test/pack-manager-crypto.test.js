'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PackManager } = require('../src/main/pack-manager');

function encrypt(plain, key) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]);
}

test('PackManager validates encrypted data.json at startup', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gtsp-pack-crypto-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const webRoot = path.join(root, 'web');
  const packsDir = path.join(root, 'packs');
  const layerDir = path.join(packsDir, 'base-1');
  fs.mkdirSync(webRoot, { recursive: true });
  fs.mkdirSync(layerDir, { recursive: true });

  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff));
  fs.writeFileSync(path.join(webRoot, 'pack-key.bin'), Buffer.from(key.map((b) => b ^ 0xa7)));

  const plain = Buffer.from(JSON.stringify({ meta: { version: 'V3_1_1' }, data: {} }), 'utf8');
  const encrypted = encrypt(plain, key);
  const dataFile = path.join(layerDir, 'data.json');
  fs.writeFileSync(dataFile, encrypted);

  const entry = {
    layer: 'base-1',
    size: plain.length,
    sha256: crypto.createHash('sha256').update(plain).digest('hex'),
    encSize: encrypted.length,
    encSha256: crypto.createHash('sha256').update(encrypted).digest('hex'),
  };
  const active = { packVersion: 1, layers: ['base-1'], activeLayer: 'base-1' };
  const effective = { packVersion: 1, layers: ['base-1'], files: { 'data.json': entry } };
  const effectiveRaw = Buffer.from(JSON.stringify(effective), 'utf8');

  const manager = new PackManager({
    paths: { packsDir, codeRoot: webRoot },
    state: {},
    config: {},
    logger: { warn() {}, info() {}, error() {} },
  });

  await manager._assertStatePair(active, effective, effectiveRaw, { checkAll: false });

  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 0x01;
  fs.writeFileSync(dataFile, tampered);
  await assert.rejects(
    () => manager._assertStatePair(active, effective, effectiveRaw, { checkAll: false }),
    /不是有效的 GTSP 数据/,
  );
});
