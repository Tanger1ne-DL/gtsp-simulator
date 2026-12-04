'use strict';

/**
 * Resource-pack manifest, signature, path and target-map helpers.
 *
 * This module is intentionally Electron-free so it can be smoke-tested with
 * plain Node.
 *
 * Signature files (pack.sig / index.sig) are JSON wrappers:
 *   {"keyId":"gtsp-pack-2026","alg":"ES256","sig":"<base64 DER>"}
 * over the raw bytes of pack.json / index.json. Raw DER and bare base64 are
 * also accepted for tolerance with older tooling.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SHA256_RE = /^[a-f0-9]{64}$/i;
const RESERVED_PAYLOAD_NAMES = new Set(['pack.json', 'pack.sig']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function sha256Buffer(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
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

function isSha256(value) {
  return typeof value === 'string' && SHA256_RE.test(value);
}

function sameSha256(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

function isSafeLayerName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 96
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
    && !name.includes('..');
}

/**
 * Validate a pack-relative path and return its canonical POSIX form.
 * Rejects traversal, absolute paths, backslashes, ADS/colon, control chars,
 * Windows reserved device names and trailing dot/space segments.
 */
function normalizePackPath(input) {
  if (typeof input !== 'string') throw new Error('资源包路径无效');
  if (!input || input.length > 512) throw new Error('资源包路径为空或过长');
  if (input.includes('\0')) throw new Error('资源包路径包含非法字符');
  if (input.includes('\\')) throw new Error(`资源包路径不能包含反斜杠: ${input}`);
  if (input.startsWith('/')) throw new Error(`资源包路径不能是绝对路径: ${input}`);
  if (/^[A-Za-z]:/.test(input)) throw new Error(`资源包路径不能包含盘符: ${input}`);
  if (input.endsWith('/')) throw new Error(`资源包文件路径不能以斜杠结尾: ${input}`);

  const parts = input.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new Error(`资源包路径包含非法片段: ${input}`);
    if (part.length > 255) throw new Error(`资源包路径片段过长: ${input}`);
    if (/[<>:"|?*\u0000-\u001f]/.test(part)) throw new Error(`资源包路径包含非法字符: ${input}`);
    if (/[. ]$/.test(part)) throw new Error(`资源包路径片段不能以点或空格结尾: ${input}`);
    if (WINDOWS_RESERVED.test(part)) throw new Error(`资源包路径使用了保留名称: ${input}`);
  }
  return parts.join('/');
}

function assertNotReservedPayloadPath(packPath) {
  if (RESERVED_PAYLOAD_NAMES.has(packPath) || RESERVED_PAYLOAD_NAMES.has(packPath.toLowerCase())) {
    throw new Error(`资源包清单不能声明保留文件: ${packPath}`);
  }
}

function validateFileEntry(entry, packPath, { allowEnc = false } = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`资源包文件条目无效: ${packPath}`);
  }
  const size = Number(entry.size);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`资源包文件大小无效: ${packPath}`);
  if (!isSha256(entry.sha256)) throw new Error(`资源包文件 SHA-256 无效: ${packPath}`);
  const out = { size, sha256: entry.sha256.toLowerCase() };
  const hasEncSize = entry.encSize !== undefined;
  const hasEncSha = entry.encSha256 !== undefined;
  if (hasEncSize || hasEncSha) {
    if (!allowEnc) throw new Error(`目标映射不能包含加密字段: ${packPath}`);
    const encSize = Number(entry.encSize);
    if (!Number.isSafeInteger(encSize) || encSize < 28) throw new Error(`资源包密文大小无效: ${packPath}`);
    if (!isSha256(entry.encSha256)) throw new Error(`资源包密文 SHA-256 无效: ${packPath}`);
    out.encSize = encSize;
    out.encSha256 = entry.encSha256.toLowerCase();
  }
  return out;
}

function validateFileMap(map, label, { allowEnc = false } = {}) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`${label} 必须是对象`);
  const out = Object.create(null);
  const folded = new Map();
  for (const [rawPath, entry] of Object.entries(map)) {
    const packPath = normalizePackPath(rawPath);
    if (packPath !== rawPath) throw new Error(`${label} 路径未规范化: ${rawPath}`);
    assertNotReservedPayloadPath(packPath);
    const lower = packPath.toLowerCase();
    if (folded.has(lower)) throw new Error(`${label} 存在大小写重复路径: ${rawPath}`);
    folded.set(lower, packPath);
    out[packPath] = validateFileEntry(entry, packPath, { allowEnc });
  }
  return out;
}

function sumSizes(files) {
  let total = 0;
  for (const entry of Object.values(files)) total += entry.size;
  return total;
}

/**
 * Validate and normalize a pack.json object.
 * Returns { manifest, type, packVersion, files, target, deletes, ... }.
 */
function validateManifest(pack, { expectedType } = {}) {
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) throw new Error('资源包清单不是 JSON 对象');
  if (pack.schemaVersion !== undefined && pack.schemaVersion !== 1) throw new Error('不支持的资源包 schemaVersion');
  if (pack.packFormat !== 2) throw new Error('不支持的资源包 packFormat');
  const enc = pack.encryption;
  if (!enc || typeof enc !== 'object' || enc.alg !== 'AES-256-GCM'
      || enc.format !== 'gtsp-enc-v1' || typeof enc.keyId !== 'string' || !enc.keyId) {
    throw new Error('资源包缺少有效的 AES 加密信息');
  }

  const type = String(pack.type || '').toLowerCase();
  if (type !== 'full' && type !== 'delta') throw new Error('资源包类型必须是 full 或 delta');
  if (expectedType && type !== expectedType) throw new Error(`资源包类型应为 ${expectedType}，实际为 ${type}`);

  if (pack.packId !== undefined && (typeof pack.packId !== 'string' || !pack.packId || pack.packId.length > 128)) {
    throw new Error('资源包 packId 无效');
  }
  if (pack.dataVersion !== undefined && (typeof pack.dataVersion !== 'string' || pack.dataVersion.length > 128)) {
    throw new Error('资源包 dataVersion 无效');
  }
  if (pack.versionLabel !== undefined && (typeof pack.versionLabel !== 'string' || pack.versionLabel.length > 512)) {
    throw new Error('资源包 versionLabel 无效');
  }

  const files = validateFileMap(pack.files, 'pack.files', { allowEnc: true });
  for (const [packPath, entry] of Object.entries(files)) {
    if (!entry.encSize || !entry.encSha256) throw new Error(`资源包文件未加密: ${packPath}`);
  }
  const fileCount = Object.keys(files).length;
  if (type === 'full' && fileCount === 0) throw new Error('全量资源包不能为空');
  const computedTotal = sumSizes(files);

  let deletes = [];
  if (pack.deletes !== undefined) {
    if (!Array.isArray(pack.deletes)) throw new Error('pack.deletes 必须是数组');
    const seen = new Set();
    for (const raw of pack.deletes) {
      const p = normalizePackPath(raw);
      if (p !== raw) throw new Error(`pack.deletes 路径未规范化: ${raw}`);
      if (seen.has(p)) throw new Error(`pack.deletes 存在重复路径: ${raw}`);
      if (files[p]) throw new Error(`资源包同时更新并删除文件: ${p}`);
      seen.add(p);
      deletes.push(p);
    }
  }

  let target = null;
  if (pack.target !== undefined) {
    target = validateFileMap(pack.target, 'pack.target', { allowEnc: false });
  }

  let packVersion;
  if (type === 'full') {
    packVersion = Number(pack.packVersion);
    if (!Number.isSafeInteger(packVersion) || packVersion <= 0) throw new Error('全量资源包 packVersion 无效');
    if (target) {
      const diff = compareFileMaps(files, target);
      if (!diff.ok) throw new Error(`全量资源包 target 与 files 不一致: ${diff.reason}`);
    }
    if (deletes.length) throw new Error('全量资源包不能包含 deletes');
  } else {
    const from = Number(pack.fromPackVersion);
    const to = Number(pack.toPackVersion !== undefined ? pack.toPackVersion : pack.packVersion);
    if (!Number.isSafeInteger(from) || from <= 0) throw new Error('增量资源包 fromPackVersion 无效');
    if (!Number.isSafeInteger(to) || to <= from) throw new Error('增量资源包 toPackVersion 无效');
    if (!isSha256(pack.basePackJsonSha256)) throw new Error('增量资源包 basePackJsonSha256 无效');
    if (!target) throw new Error('增量资源包缺少 target 完整映射');
    packVersion = to;
  }

  if (files['data.json'] === undefined && target && target['data.json'] === undefined) {
    throw new Error('资源包缺少 data.json');
  }
  if (type === 'full' && files['data.json'] === undefined) {
    throw new Error('全量资源包缺少 data.json');
  }

  const declaredFileCount = pack.fileCount !== undefined ? Number(pack.fileCount) : null;
  const declaredTotalBytes = pack.totalBytes !== undefined ? Number(pack.totalBytes) : null;
  const targetFileCount = target ? Object.keys(target).length : 0;
  const targetTotalBytes = target ? sumSizes(target) : 0;
  const acceptableCounts = type === 'delta' ? new Set([fileCount, targetFileCount]) : new Set([fileCount]);
  if (declaredFileCount !== null && !acceptableCounts.has(declaredFileCount)) {
    throw new Error('资源包 fileCount 与清单不一致');
  }
  const acceptableTotals = type === 'delta' ? new Set([computedTotal, targetTotalBytes]) : new Set([computedTotal]);
  if (declaredTotalBytes !== null && !acceptableTotals.has(declaredTotalBytes)) {
    throw new Error('资源包 totalBytes 与清单不一致');
  }

  return {
    manifest: pack,
    type,
    packId: pack.packId || '',
    packVersion,
    fromPackVersion: type === 'delta' ? Number(pack.fromPackVersion) : null,
    toPackVersion: type === 'delta' ? packVersion : null,
    dataVersion: String(pack.dataVersion || ''),
    versionLabel: String(pack.versionLabel || ''),
    files,
    target,
    deletes,
  };
}

function compareFileMaps(actual, target) {
  const actualKeys = Object.keys(actual);
  const targetKeys = Object.keys(target);
  if (actualKeys.length !== targetKeys.length) {
    return { ok: false, reason: `文件数量不一致（${actualKeys.length} ≠ ${targetKeys.length}）` };
  }
  for (const key of targetKeys) {
    const a = actual[key];
    if (!a) return { ok: false, reason: `缺少文件 ${key}` };
    const t = target[key];
    if (Number(a.size) !== Number(t.size)) return { ok: false, reason: `文件大小不一致: ${key}` };
    if (!sameSha256(a.sha256, t.sha256)) return { ok: false, reason: `文件 SHA-256 不一致: ${key}` };
  }
  for (const key of actualKeys) {
    if (!target[key]) return { ok: false, reason: `存在多余文件 ${key}` };
  }
  // Final map must not be ambiguous on case-insensitive filesystems.
  const folded = new Map();
  for (const key of actualKeys) {
    const lower = key.toLowerCase();
    if (folded.has(lower) && folded.get(lower) !== key) {
      return { ok: false, reason: `存在大小写重复路径: ${key}` };
    }
    folded.set(lower, key);
  }
  return { ok: true };
}

function buildEffectiveFromFull(manifestInfo, layerName) {
  if (!isSafeLayerName(layerName)) throw new Error('资源包层名称无效');
  const { files, packVersion, dataVersion, versionLabel } = manifestInfo;
  const effectiveFiles = Object.create(null);
  for (const [packPath, entry] of Object.entries(files)) {
    effectiveFiles[packPath] = {
      layer: layerName,
      size: entry.size,
      sha256: entry.sha256,
      encSize: entry.encSize,
      encSha256: entry.encSha256,
    };
  }
  return {
    schemaVersion: 1,
    packVersion,
    dataVersion,
    versionLabel,
    layers: [layerName],
    files: effectiveFiles,
  };
}

function applyDeltaToEffective(currentEffective, manifestInfo, layerName) {
  if (!currentEffective || !currentEffective.files) throw new Error('当前资源包状态无效，无法应用增量');
  if (!isSafeLayerName(layerName)) throw new Error('资源包层名称无效');
  const files = Object.create(null);
  for (const [packPath, entry] of Object.entries(currentEffective.files)) {
    files[packPath] = { ...entry };
  }
  for (const deleted of manifestInfo.deletes) delete files[deleted];
  for (const [packPath, entry] of Object.entries(manifestInfo.files)) {
    files[packPath] = {
      layer: layerName,
      size: entry.size,
      sha256: entry.sha256,
      encSize: entry.encSize,
      encSha256: entry.encSha256,
    };
  }
  const target = manifestInfo.target;
  const diff = compareFileMaps(files, target);
  if (!diff.ok) throw new Error(`增量目标映射不一致: ${diff.reason}`);
  const layers = Array.isArray(currentEffective.layers) ? [...currentEffective.layers] : [];
  if (!layers.includes(layerName)) layers.push(layerName);
  return {
    schemaVersion: 1,
    packVersion: manifestInfo.packVersion,
    dataVersion: manifestInfo.dataVersion || currentEffective.dataVersion || '',
    versionLabel: manifestInfo.versionLabel || currentEffective.versionLabel || '',
    layers,
    files,
  };
}

function effectiveToSizeShaMap(effective) {
  const out = Object.create(null);
  for (const [p, entry] of Object.entries(effective.files || {})) {
    out[p] = { size: entry.size, sha256: entry.sha256 };
  }
  return out;
}

function verifyEffectiveTarget(effective, target) {
  return compareFileMaps(effectiveToSizeShaMap(effective), target);
}

function decodeSignatureBlob(signatureData) {
  if (!Buffer.isBuffer(signatureData) || signatureData.length === 0) throw new Error('签名文件为空');
  const text = signatureData.toString('utf8').trim();

  if (text.startsWith('{')) {
    let wrapper;
    try {
      wrapper = JSON.parse(text);
    } catch {
      throw new Error('签名文件 JSON 格式无效');
    }
    if (!wrapper || typeof wrapper.sig !== 'string' || !wrapper.sig.trim()) throw new Error('签名文件缺少 sig 字段');
    if (wrapper.alg && !/^ES256$/i.test(String(wrapper.alg))) throw new Error(`不支持的签名算法: ${wrapper.alg}`);
    const cleaned = wrapper.sig.replace(/\s+/g, '');
    const decoded = Buffer.from(cleaned, 'base64');
    if (!decoded.length) throw new Error('签名 base64 内容为空');
    return decoded;
  }

  // Bare base64 text (legacy tooling) vs raw DER. A DER buffer decoded as
  // UTF-8 normally contains replacement characters, so the regex rejects it.
  if (/^[A-Za-z0-9+/=\r\n\s]+$/.test(text) && text.replace(/\s+/g, '').length % 4 === 0) {
    const decoded = Buffer.from(text.replace(/\s+/g, ''), 'base64');
    if (decoded.length) return decoded;
  }
  return signatureData;
}

let cachedKey = null;
let cachedKeyPath = '';
let cachedKeyStamp = 0;

function loadPublicKey(pemPath) {
  let stat;
  try {
    stat = fs.statSync(pemPath);
  } catch {
    throw new Error('缺少资源包签名公钥 pack-public.pem');
  }
  const stamp = stat.mtimeMs + stat.size;
  if (cachedKey && cachedKeyPath === pemPath && cachedKeyStamp === stamp) return cachedKey;
  let pem;
  try {
    pem = fs.readFileSync(pemPath, 'utf8');
  } catch {
    throw new Error('无法读取资源包签名公钥');
  }
  let key;
  try {
    key = crypto.createPublicKey(pem);
  } catch {
    throw new Error('资源包签名公钥格式无效');
  }
  if (key.asymmetricKeyType !== 'ec') throw new Error('资源包签名公钥不是 EC 密钥');
  const curve = key.asymmetricKeyDetails && key.asymmetricKeyDetails.namedCurve;
  if (curve && !['prime256v1', 'P-256', 'secp256r1'].includes(curve)) {
    throw new Error(`资源包签名公钥不是 P-256（${curve}）`);
  }
  cachedKey = key;
  cachedKeyPath = pemPath;
  cachedKeyStamp = stamp;
  return key;
}

function verifySignature(data, signatureFileData, publicKey) {
  const signature = decodeSignatureBlob(signatureFileData);
  try {
    return crypto.verify('sha256', data, { key: publicKey, dsaEncoding: 'der' }, signature) === true;
  } catch {
    return false;
  }
}

function verifySignedJson({ jsonPath, signaturePath, publicKeyPath }) {
  const data = fs.readFileSync(jsonPath);
  const sig = fs.readFileSync(signaturePath);
  const key = loadPublicKey(publicKeyPath);
  if (!verifySignature(data, sig, key)) throw new Error('签名校验失败');
  let parsed;
  try {
    parsed = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('签名文件对应的 JSON 格式无效');
  }
  return { data, json: parsed };
}

function assertFileSetMatchesManifest(actualFiles, manifestInfo, { allowPackFiles = true } = {}) {
  const actual = actualFiles instanceof Set ? actualFiles : new Set(actualFiles);
  const expected = new Set(Object.keys(manifestInfo.files));
  if (allowPackFiles) {
    expected.add('pack.json');
    expected.add('pack.sig');
  }
  for (const file of actual) {
    if (!expected.has(file)) throw new Error(`资源包包含未声明文件: ${file}`);
  }
  for (const file of Object.keys(manifestInfo.files)) {
    if (!actual.has(file)) throw new Error(`资源包缺少声明文件: ${file}`);
  }
}

module.exports = {
  RESERVED_PAYLOAD_NAMES,
  sha256Buffer,
  sha256File,
  isSha256,
  sameSha256,
  isSafeLayerName,
  normalizePackPath,
  validateManifest,
  validateFileMap,
  compareFileMaps,
  buildEffectiveFromFull,
  applyDeltaToEffective,
  effectiveToSizeShaMap,
  verifyEffectiveTarget,
  decodeSignatureBlob,
  loadPublicKey,
  verifySignature,
  verifySignedJson,
  assertFileSetMatchesManifest,
};
