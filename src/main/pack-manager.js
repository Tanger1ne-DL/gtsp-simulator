'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { dialog } = require('electron');

const { atomicWriteFile, isPlainObject } = require('./config');
const pf = require('./pack-format');
const { extractZip } = require('./zip');
const downloader = require('./downloader');

const HISTORY_LIMIT = 5;
const FULL_TO_DELTA_RATIO = 0.85;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function toInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
}

function versionCompare(a, b) {
  const pa = String(a || '0').split(/[.+-]/).map((x) => toInt(x));
  const pb = String(b || '0').split(/[.+-]/).map((x) => toInt(x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function parseJsonText(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''));
}

function decryptPayload(encrypted, entry, key) {
  if (!Buffer.isBuffer(encrypted) || encrypted.length < 28) {
    throw new Error('\u52A0\u5BC6\u8D44\u6E90\u6587\u4EF6\u957F\u5EA6\u65E0\u6548');
  }
  const encSize = Number(entry.encSize);
  if (Number.isSafeInteger(encSize) && encSize > 0 && encrypted.length !== encSize) {
    throw new Error('\u52A0\u5BC6\u8D44\u6E90\u6587\u4EF6\u5927\u5C0F\u4E0D\u4E00\u81F4');
  }
  if (entry.encSha256 && !pf.sameSha256(entry.encSha256, pf.sha256Buffer(encrypted))) {
    throw new Error('\u52A0\u5BC6\u8D44\u6E90\u6587\u4EF6\u54C8\u5E0C\u4E0D\u4E00\u81F4');
  }
  const nonce = encrypted.subarray(0, 12);
  const tag = encrypted.subarray(encrypted.length - 16);
  const body = encrypted.subarray(12, encrypted.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  let plain;
  try {
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new Error('\u8D44\u6E90\u6587\u4EF6\u89E3\u5BC6\u5931\u8D25');
  }
  const size = Number(entry.size);
  if (Number.isSafeInteger(size) && size >= 0 && plain.length !== size) {
    throw new Error('\u89E3\u5BC6\u540E\u5927\u5C0F\u4E0D\u4E00\u81F4');
  }
  if (!pf.sameSha256(entry.sha256, pf.sha256Buffer(plain))) {
    throw new Error('\u89E3\u5BC6\u540E\u54C8\u5E0C\u4E0D\u4E00\u81F4');
  }
  return plain;
}

async function readJsonFile(file) {
  try {
    return parseJsonText(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function readFileOptional(file) {
  try {
    return await fsp.readFile(file);
  } catch {
    return null;
  }
}

async function pathExists(file) {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

async function safeUnlink(file) {
  try {
    await fsp.unlink(file);
  } catch {
    /* absent */
  }
}

async function moveDirectory(src, dst) {
  try {
    await fsp.rename(src, dst);
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EACCES')) {
      await fsp.cp(src, dst, { recursive: true, errorOnExist: true, force: false });
      await fsp.rm(src, { recursive: true, force: true });
      return;
    }
    throw err;
  }
}

function artifactFrom(value, indexUrl, label) {
  if (!value || typeof value !== 'object') throw new Error(`更新索引缺少${label}下载信息`);
  const rawUrl = value.url || value.path;
  if (!rawUrl) throw new Error(`更新索引缺少${label}下载地址`);
  const size = value.size !== undefined ? Number(value.size) : 0;
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`${label}大小无效`);
  const sha256 = String(value.sha256 || value.hash || '').toLowerCase();
  if (!pf.isSha256(sha256)) throw new Error(`${label} SHA-256 无效`);
  return {
    kind: label === '增量资源包' ? 'delta' : 'full',
    url: downloader.resolveRemoteUrl(indexUrl, rawUrl),
    size,
    sha256,
    basePackJsonSha256: value.basePackJsonSha256 ? String(value.basePackJsonSha256).toLowerCase() : '',
  };
}

class PackManager {
  constructor({ paths, state, config, logger, getWindow, afterPackChange, appVersion }) {
    this.paths = paths;
    this.state = state;
    this.config = config;
    this.logger = logger;
    this.getWindow = getWindow || (() => null);
    this.afterPackChange = afterPackChange || (async () => {});
    this.appVersion = appVersion || '0.0.0';

    this.active = null;
    this.effective = null;
    this.history = [];
    this.pendingUpdate = null;
    this._busy = false;
    this._task = null;
  }

  // ---------------------------------------------------------------- startup

  async init() {
    await this._cleanupStaging();
    await this._cleanupDownloads();
    this.history = await this._loadHistory();

    const activeRaw = await readFileOptional(this.paths.activeFile);
    const effectiveRaw = await readFileOptional(this.paths.effectiveFile);
    let active = null;
    let effective = null;
    if (activeRaw && effectiveRaw) {
      try {
        active = parseJsonText(activeRaw.toString('utf8'));
        effective = parseJsonText(effectiveRaw.toString('utf8'));
        await this._assertStatePair(active, effective, effectiveRaw, { checkAll: false });
      } catch (err) {
        this.logger.warn(`[packs] active/effective state invalid: ${err.message}`);
        active = null;
        effective = null;
      }
    }

    if (!active || !effective) {
      const recovered = await this._recoverFromHistory();
      if (recovered) {
        active = this.active;
        effective = this.effective;
      }
    }

    if (active && effective) {
      this.active = active;
      this.effective = effective;
    } else {
      this.active = null;
      this.effective = null;
      // Never let the local server serve a stale effective map that does not
      // belong to a valid active chain.
      await safeUnlink(this.paths.effectiveFile);
      await safeUnlink(this.paths.activeFile);
    }

    this._applyStateFromCurrent();
    this.logger.info(
      this.active
        ? `[packs] loaded r${this.active.packVersion} (${this.active.dataVersion || 'unknown data'}), layers=${(this.active.layers || []).join(',')}`
        : '[packs] no active resource pack',
    );
    return this.state.snapshot();
  }

  getPackVersion() {
    return this.active ? toInt(this.active.packVersion) : 0;
  }

  hasPack() {
    return !!this.active;
  }

  getSettings() {
    return this.config.getPublicSettings();
  }

  // -------------------------------------------------------------- public API

  checkPack({ silent = false } = {}) {
    if (this._busy) return this.state.snapshot();
    return this._runTask(async () => {
      this._setProgress('checking', 0, '正在检查资源包更新…');
      await this._doCheckPack('');
      this._finishCheck();
    }, { silent });
  }

  downloadPack(indexUrlOverride) {
    if (this._busy) return this.state.snapshot();
    return this._runTask(async () => {
      this._setProgress('checking', 0, '正在检查资源包更新…');
      const override = indexUrlOverride ? String(indexUrlOverride).trim() : '';
      const normalizedOverride = override ? downloader.normalizeIndexUrl(override) : '';
      if (!this.pendingUpdate || (normalizedOverride && this.pendingUpdate.indexUrl !== normalizedOverride)) {
        await this._doCheckPack(override);
      }
      if (!this.pendingUpdate) {
        this._finish('idle', 0, '已是最新资源包');
        return;
      }
      await this._doDownloadPending();
    });
  }

  importPack(filePath) {
    if (this._busy) return this.state.snapshot();
    return this._runTask(async () => {
      this._setProgress('checking', 0, '请选择要导入的资源包…');
      const explicit = typeof filePath === 'string' ? filePath.trim() : '';
      let target = explicit;
      if (target) {
        let stat;
        try {
          target = path.resolve(target);
          stat = await fsp.stat(target);
        } catch {
          throw new Error('找不到这个资源包文件');
        }
        if (!stat.isFile() || !/\.zip$/i.test(target)) throw new Error('请选择 .zip 资源包文件');
        if (stat.size > 2 * 1024 * 1024 * 1024) throw new Error('资源包文件过大');
      } else {
        const window = this._window();
        const options = {
          title: '导入 GTSP 资源包',
          buttonLabel: '导入',
          properties: ['openFile'],
          filters: [{ name: 'GTSP 资源包 (*.zip)', extensions: ['zip'] }],
        };
        let result;
        try {
          result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        } catch (err) {
          throw new Error(`无法打开文件选择器：${err.message}`);
        }
        if (result.canceled || !result.filePaths || !result.filePaths.length) {
          this._finish('idle', 0, '');
          return;
        }
        target = result.filePaths[0];
      }
      this._setProgress('verifying', 62, '正在校验资源包…');
      await this._installArchive(target, { source: 'import', expected: null });
    });
  }

  rollbackPack() {
    if (this._busy) return this.state.snapshot();
    return this._runTask(async () => {
      this._setProgress('applying', 50, '正在回滚资源包…');
      const rolled = await this._rollbackInternal('user request');
      if (!rolled) throw new Error('没有可回滚的资源包版本');
      this._setProgress('applying', 94, '正在重新载入…');
      await this.afterPackChange('rollback');
      this._finish('done', 100, '已回滚到上一个资源包版本');
    });
  }

  async rollbackForRecovery(reason) {
    if (this._busy) return false;
    try {
      this.logger.warn(`[packs] automatic rollback: ${reason}`);
      return await this._rollbackInternal(reason);
    } catch (err) {
      this.logger.error(`[packs] automatic rollback failed: ${err.message}`);
      return false;
    }
  }

  setSettings(patch) {
    const settings = this.config.setSettings(patch || {});
    this.state.setSettings(settings);
    this.state.setProgress({ error: '' });
    return this.state.snapshot();
  }

  // ---------------------------------------------------------------- checking

  async _doCheckPack(indexUrlOverride) {
    const settings = this.config.getSettings();
    const raw = String(indexUrlOverride || settings.packIndexUrl || '').trim();
    if (!raw) throw new Error('未配置资源包更新源，请先在设置中填写索引 URL');

    // A failed check must not leave a stale download target behind.
    this.pendingUpdate = null;
    const indexUrl = downloader.normalizeIndexUrl(raw);
    let indexBuffer;
    try {
      indexBuffer = await downloader.fetchBuffer(indexUrl, { maxBytes: 4 * 1024 * 1024 });
    } catch (err) {
      throw new Error(`下载资源包索引失败：${err.message}`);
    }

    const signatureBuffer = await this._fetchIndexSignature(indexUrl);
    const key = pf.loadPublicKey(this.paths.publicKeyFile);
    if (!pf.verifySignature(indexBuffer, signatureBuffer, key)) {
      throw new Error('资源包索引签名校验失败');
    }

    let index;
    try {
      index = parseJsonText(indexBuffer.toString('utf8'));
    } catch {
      throw new Error('资源包索引不是有效的 JSON');
    }

    const parsed = this._parseIndex(index, indexUrl);
    if (!parsed.latestPackVersion) throw new Error('更新索引中没有可用的资源包版本');

    const minElectron = parsed.minApp && parsed.minApp.electron ? String(parsed.minApp.electron) : '';
    if (minElectron && versionCompare(this.appVersion, minElectron) < 0) {
      throw new Error(`该资源包需要应用 v${minElectron} 或更高版本（当前 v${this.appVersion}）`);
    }

    const currentVersion = this.getPackVersion();
    const updateAvailable = parsed.latestPackVersion > currentVersion;
    let pending = null;
    if (updateAvailable) {
      const candidates = parsed.deltas
        .filter((d) => d.fromPackVersion === currentVersion && d.toPackVersion === parsed.latestPackVersion)
        .sort((a, b) => a.size - b.size);
      const delta = candidates[0] || null;
      const full = parsed.full;
      const fullIsLatest = !!full && parsed.fullPackVersion === parsed.latestPackVersion;
      if (delta && fullIsLatest && full.size > 0 && delta.size > 0 && delta.size < full.size * FULL_TO_DELTA_RATIO) {
        pending = { ...delta, kind: 'delta' };
      } else if (fullIsLatest) {
        pending = { ...full, kind: 'full' };
      } else if (delta) {
        // Delta-only latest release: packs[] may only contain an older full
        // package, which must not be downloaded as if it were the latest.
        pending = { ...delta, kind: 'delta' };
      } else if (full) {
        throw new Error(`更新索引缺少 r${parsed.latestPackVersion} 的完整资源包，无法从当前版本更新`);
      } else {
        throw new Error('更新索引缺少可用的资源包下载地址');
      }
    }

    if (pending) {
      pending.indexUrl = indexUrl;
      pending.packVersion = parsed.latestPackVersion;
      pending.dataVersion = parsed.dataVersion;
      pending.versionLabel = parsed.versionLabel;
      pending.notes = parsed.notes;
      pending.fromPackVersion = pending.kind === 'delta' ? pending.fromPackVersion : 0;
    }
    this.pendingUpdate = pending;

    this.state.setLatestPack({
      latestPackVersion: parsed.latestPackVersion,
      latestDataVersion: parsed.dataVersion,
      packUpdateAvailable: updateAvailable,
      packNotes: parsed.notes,
    });
    this.logger.info(
      pending
        ? `[packs] update available r${parsed.latestPackVersion} via ${pending.kind} (${downloader.formatBytes(pending.size)})`
        : `[packs] up to date at r${currentVersion} (latest r${parsed.latestPackVersion})`,
    );
  }

  async _fetchIndexSignature(indexUrl) {
    const appended = (() => {
      try {
        const u = new URL(indexUrl);
        u.pathname = `${u.pathname}.sig`;
        return u.toString();
      } catch {
        return `${indexUrl}.sig`;
      }
    })();
    const candidates = [downloader.siblingSignatureUrl(indexUrl), appended];
    let lastError = null;
    for (const candidate of [...new Set(candidates)]) {
      try {
        return await downloader.fetchBuffer(candidate, { maxBytes: 256 * 1024 });
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(`无法下载资源包索引签名：${lastError ? lastError.message : '未知错误'}`);
  }

  _parseIndex(index, indexUrl) {
    if (!isPlainObject(index)) throw new Error('资源包索引格式无效');

    let packs = [];
    if (Array.isArray(index.packs)) packs = index.packs.filter(isPlainObject);
    else if (isPlainObject(index.packs)) {
      packs = Object.entries(index.packs).map(([version, value]) => (
        isPlainObject(value) ? { packVersion: toInt(version), ...value } : null
      )).filter(Boolean);
    }

    let latestVersion = toInt(index.latestPackVersion);
    if (!latestVersion && typeof index.latest === 'number') latestVersion = toInt(index.latest);
    if (!latestVersion && isPlainObject(index.latest)) latestVersion = toInt(index.latest.packVersion || index.latest.toPackVersion);
    if (!latestVersion && packs.length) latestVersion = Math.max(...packs.map((p) => toInt(p.packVersion)));

    let latestEntry = packs.find((p) => toInt(p.packVersion) === latestVersion) || null;
    if (!latestEntry && packs.length) {
      latestEntry = packs.reduce((best, p) => (toInt(p.packVersion) > toInt(best.packVersion) ? p : best), packs[0]);
      // Keep the index's latestPackVersion when the newest release is delta-only;
      // only fall back to the newest full pack when the index did not declare one.
      if (!latestVersion) latestVersion = toInt(latestEntry.packVersion) || latestVersion;
    }
    const latestObj = isPlainObject(index.latest) ? index.latest : {};
    const meta = latestEntry || latestObj;
    const latestEntryVersion = latestEntry ? toInt(latestEntry.packVersion) : 0;
    const metaMatchesLatest = !latestEntry || latestEntryVersion === latestVersion;

    let fullSource = null;
    let fullPackVersion = 0;
    if (latestEntry) {
      const candidate = latestEntry.full && isPlainObject(latestEntry.full) ? latestEntry.full : latestEntry;
      if (candidate && candidate.url) {
        fullSource = candidate;
        fullPackVersion = latestEntryVersion;
      }
    }
    if (!fullSource && isPlainObject(latestObj.full) && latestObj.full.url) {
      fullSource = latestObj.full;
      fullPackVersion = toInt(latestObj.full.packVersion) || latestVersion;
    }
    if (!fullSource && isPlainObject(index.full) && index.full.url) {
      fullSource = index.full;
      fullPackVersion = toInt(index.full.packVersion) || latestVersion;
    }
    if (!fullSource && latestObj.url) {
      fullSource = latestObj;
      fullPackVersion = toInt(latestObj.packVersion) || latestVersion;
    }

    const full = fullSource && fullSource.url ? artifactFrom(fullSource, indexUrl, '全量资源包') : null;
    if (full && full.kind !== 'full') full.kind = 'full';

    const rawDeltas = [];
    for (const value of [
      index.deltas,
      latestObj.deltas,
      meta.deltas,
    ]) {
      if (Array.isArray(value)) rawDeltas.push(...value);
    }
    for (const value of [latestObj.delta, meta.delta]) {
      if (isPlainObject(value)) rawDeltas.push(value);
    }
    const deltas = [];
    const deltaSeen = new Set();
    let latestDeltaMeta = null;
    for (const raw of rawDeltas) {
      if (!isPlainObject(raw)) continue;
      const from = toInt(raw.fromPackVersion !== undefined ? raw.fromPackVersion : raw.from);
      const to = toInt(raw.toPackVersion !== undefined ? raw.toPackVersion : (raw.to !== undefined ? raw.to : latestVersion));
      if (from <= 0 || to <= from) continue;
      try {
        const artifact = artifactFrom(raw, indexUrl, '增量资源包');
        artifact.kind = 'delta';
        artifact.fromPackVersion = from;
        artifact.toPackVersion = to;
        artifact.basePackJsonSha256 = artifact.basePackJsonSha256 || (raw.basePackJsonSha256 ? String(raw.basePackJsonSha256).toLowerCase() : '');
        if (to === latestVersion) {
          latestDeltaMeta = {
            dataVersion: typeof raw.dataVersion === 'string' ? raw.dataVersion : '',
            versionLabel: typeof raw.versionLabel === 'string' ? raw.versionLabel : '',
            notes: typeof raw.notes === 'string' ? raw.notes : '',
            minApp: isPlainObject(raw.minApp) ? raw.minApp : null,
          };
        }
        const key = `${from}|${to}|${artifact.url}|${artifact.size}|${artifact.sha256}`;
        if (deltaSeen.has(key)) continue;
        deltaSeen.add(key);
        deltas.push(artifact);
      } catch (err) {
        this.logger.warn(`[packs] ignoring malformed delta entry: ${err.message}`);
      }
    }

    if (!latestVersion) {
      const maxTo = deltas.reduce((max, d) => Math.max(max, d.toPackVersion), 0);
      if (maxTo) latestVersion = maxTo;
    }

    const metaDataVersion = metaMatchesLatest ? String(meta.dataVersion || '') : '';
    const metaVersionLabel = metaMatchesLatest ? String(meta.versionLabel || '') : '';
    const metaNotes = metaMatchesLatest ? String(meta.notes || '') : '';
    const dataVersion = String(
      index.latestDataVersion
      || latestObj.dataVersion
      || (latestDeltaMeta && latestDeltaMeta.dataVersion)
      || metaDataVersion
      || '',
    );
    const versionLabel = String(
      index.latestVersionLabel
      || latestObj.versionLabel
      || (latestDeltaMeta && latestDeltaMeta.versionLabel)
      || metaVersionLabel
      || '',
    );
    const notes = String(
      index.notes
      || latestObj.notes
      || (latestDeltaMeta && latestDeltaMeta.notes)
      || metaNotes
      || '',
    );
    let minApp = {};
    if (isPlainObject(meta.minApp) && metaMatchesLatest) minApp = meta.minApp;
    else if (latestDeltaMeta && isPlainObject(latestDeltaMeta.minApp)) minApp = latestDeltaMeta.minApp;
    else if (isPlainObject(index.minApp)) minApp = index.minApp;
    else if (isPlainObject(latestObj.minApp)) minApp = latestObj.minApp;

    return {
      latestPackVersion: latestVersion,
      dataVersion,
      versionLabel,
      notes,
      minApp,
      full,
      fullPackVersion,
      deltas,
    };
  }

  _finishCheck() {
    const update = this.state.snapshot();
    if (update.packUpdateAvailable) {
      this._finish('idle', 0, `发现资源包 r${update.latestPackVersion}${update.latestDataVersion ? ` · ${update.latestDataVersion}` : ''}`);
    } else {
      this._finish('idle', 0, '已是最新资源包');
    }
  }

  // --------------------------------------------------------------- download

  async _doDownloadPending() {
    const pending = this.pendingUpdate;
    if (!pending) return;
    const suffix = pending.kind === 'delta' ? `-from-${pending.fromPackVersion}` : '';
    const zipName = `gtsp-${pending.kind}-r${pending.packVersion}${suffix}.zip`;
    const destination = path.join(this.paths.downloadsDir, zipName);
    this._setProgress('downloading', 4, `正在下载资源包 r${pending.packVersion}…`);
    this.logger.info(`[packs] downloading ${pending.url} -> ${destination}`);

    let result;
    try {
      result = await downloader.downloadToFile(pending.url, destination, {
        expectedSize: pending.size,
        sha256: pending.sha256,
        onProgress: (p) => {
          const percent = 4 + Math.max(0, Math.min(100, p.percent)) * 0.6;
          this._setProgress('downloading', percent, `正在下载资源包 r${pending.packVersion}…`);
        },
      });
    } catch (err) {
      throw new Error(`资源包下载失败：${err.message}`);
    }

    this.logger.info(`[packs] downloaded ${downloader.formatBytes(result.size)} sha256=${result.sha256}`);
    this._setProgress('verifying', 68, '正在校验资源包…');
    await this._installArchive(destination, {
      source: 'download',
      expected: {
        kind: pending.kind,
        packVersion: pending.packVersion,
        fromPackVersion: pending.fromPackVersion || 0,
        basePackJsonSha256: pending.basePackJsonSha256 || '',
      },
    });
    await safeUnlink(destination);
  }

  // ---------------------------------------------------------------- install

  async _installArchive(zipPath, { source, expected }) {
    const staging = path.join(this.paths.stagingDir, `install-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    let layerName = '';
    let layerMoved = false;
    try {
      this._setProgress('verifying', 66, '正在解压资源包…');
      let extracted;
      try {
        extracted = await extractZip(zipPath, staging);
      } catch (err) {
        throw new Error(`资源包解压失败：${err.message}`);
      }

      const packPath = path.join(staging, 'pack.json');
      const packBuffer = await readFileOptional(packPath);
      if (!packBuffer) throw new Error('资源包缺少 pack.json');
      const sigBuffer = await readFileOptional(path.join(staging, 'pack.sig'));

      let signed = false;
      if (sigBuffer) {
        const key = pf.loadPublicKey(this.paths.publicKeyFile);
        signed = pf.verifySignature(packBuffer, sigBuffer, key);
        // An invalid signature is never downgraded to "unsigned": it means
        // the pack was modified after signing.
        if (!signed) throw new Error('资源包签名校验失败');
      } else if (source === 'download') {
        throw new Error('资源包缺少有效签名');
      }
      if (!signed) {
        if (!this.config.getSettings().allowUnsignedLocalPacks) {
          throw new Error('此资源包未签名，已拒绝导入（可在设置中允许本地未签名包）');
        }
      }

      let manifest;
      try {
        manifest = parseJsonText(packBuffer.toString('utf8'));
      } catch {
        throw new Error('资源包 pack.json 不是有效的 JSON');
      }
      const info = pf.validateManifest(manifest);

      if (!signed) {
        const confirmed = await this._confirmUnsigned(info);
        if (!confirmed) throw new Error('已取消导入未签名资源包');
      }

      if (expected) {
        if (expected.kind && info.type !== expected.kind) {
          throw new Error(`资源包类型与更新索引不一致（${info.type} ≠ ${expected.kind}）`);
        }
        if (expected.packVersion && info.packVersion !== expected.packVersion) {
          throw new Error(`资源包版本与更新索引不一致（r${info.packVersion} ≠ r${expected.packVersion}）`);
        }
        if (expected.kind === 'delta' && expected.fromPackVersion && info.fromPackVersion !== expected.fromPackVersion) {
          throw new Error('增量资源包起始版本与更新索引不一致');
        }
        if (expected.basePackJsonSha256 && !pf.sameSha256(expected.basePackJsonSha256, info.manifest.basePackJsonSha256)) {
          throw new Error('增量资源包基础清单哈希与更新索引不一致');
        }
      }

      const actualPaths = new Set(extracted.files.map((f) => f.path));
      pf.assertFileSetMatchesManifest(actualPaths, info, { allowPackFiles: true });

      await this._verifyPayload(staging, info, extracted.files);

      layerName = await this._chooseLayerName(info);
      const layerDir = path.join(this.paths.packsDir, layerName);
      this._setProgress('applying', 84, '正在应用资源包…');

      let nextEffective;
      let nextActive;
      if (info.type === 'full') {
        nextEffective = pf.buildEffectiveFromFull(info, layerName);
        nextActive = {
          schemaVersion: 1,
          packVersion: info.packVersion,
          dataVersion: info.dataVersion,
          versionLabel: info.versionLabel,
          layers: [layerName],
          activeLayer: layerName,
          lastPackJsonSha256: pf.sha256Buffer(packBuffer),
          activatedAt: new Date().toISOString(),
        };
      } else {
        if (!this.active || !this.effective) throw new Error('当前没有可用资源包，无法应用增量包');
        if (this.active.packVersion !== info.fromPackVersion) {
          throw new Error(`增量包版本不匹配（需要 r${info.fromPackVersion}，当前 r${this.active.packVersion}）`);
        }
        const currentLayer = this.active.activeLayer;
        const basePackBuffer = await readFileOptional(path.join(this.paths.packsDir, currentLayer, 'pack.json'));
        if (!basePackBuffer) throw new Error('当前资源包的 pack.json 缺失，无法校验增量基础');
        const baseHash = pf.sha256Buffer(basePackBuffer);
        if (!pf.sameSha256(baseHash, info.manifest.basePackJsonSha256)) {
          throw new Error('增量资源包的基础版本哈希不匹配');
        }
        nextEffective = pf.applyDeltaToEffective(this.effective, info, layerName);
        if (!nextEffective.files['data.json']) throw new Error('增量应用后缺少 data.json');
        nextActive = {
          schemaVersion: 1,
          packVersion: info.packVersion,
          dataVersion: nextEffective.dataVersion,
          versionLabel: nextEffective.versionLabel,
          layers: nextEffective.layers,
          activeLayer: layerName,
          lastPackJsonSha256: pf.sha256Buffer(packBuffer),
          activatedAt: new Date().toISOString(),
        };
      }

      await moveDirectory(staging, layerDir);
      layerMoved = true;

      const previousActive = this.active ? clone(this.active) : null;
      const previousEffective = this.effective ? clone(this.effective) : null;
      const previousEffectiveText = await readFileOptional(this.paths.effectiveFile);

      const effectiveText = `${JSON.stringify(nextEffective, null, 2)}\n`;
      const effectiveSha = pf.sha256Buffer(Buffer.from(effectiveText, 'utf8'));
      nextActive.effectiveSha256 = effectiveSha;
      const activeText = `${JSON.stringify(nextActive, null, 2)}\n`;

      try {
        atomicWriteFile(this.paths.effectiveFile, effectiveText);
        atomicWriteFile(this.paths.activeFile, activeText);
      } catch (err) {
        if (previousEffectiveText) {
          try {
            atomicWriteFile(this.paths.effectiveFile, previousEffectiveText);
          } catch {
            /* ignore */
          }
        } else {
          await safeUnlink(this.paths.effectiveFile);
        }
        throw new Error(`写入资源包状态失败：${err.message}`);
      }

      this.active = nextActive;
      this.effective = nextEffective;

      if (previousActive && previousEffective) {
        this.history.push({ active: previousActive, effective: previousEffective, at: new Date().toISOString() });
        if (this.history.length > HISTORY_LIMIT) this.history = this.history.slice(-HISTORY_LIMIT);
      }
      this._saveHistory();
      this.pendingUpdate = null;
      this._applyStateFromCurrent();
      this._gcLayers();

      this.logger.info(
        `[packs] activated r${nextActive.packVersion} (${nextActive.dataVersion || 'unknown'}) layer=${layerName} totalLayers=${nextEffective.layers.length}`,
      );
      this.state.setProgress({ busy: true, phase: 'applying', percent: 98, message: '正在重新载入…', error: '' });
      try {
        await this.afterPackChange('activate');
      } catch (err) {
        this.logger.error(`[packs] post-activation reload failed: ${err.message}`);
        throw new Error(`资源包已激活，但重新载入失败：${err.message}`);
      }
      this._setProgress('done', 100, `资源包 r${nextActive.packVersion} 已安装`);
      this._finish('done', 100, `资源包 r${nextActive.packVersion} 已安装`);
    } catch (err) {
      if (layerMoved && layerName && !this._isLayerReferenced(layerName)) {
        try {
          await fsp.rm(path.join(this.paths.packsDir, layerName), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      throw err;
    } finally {
      try {
        await fsp.rm(staging, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  async _verifyPayload(staging, info, actualFiles) {
    const entries = Object.entries(info.files);
    const total = entries.length || 1;
    let index = 0;
    for (const [packPath, expected] of entries) {
      const file = path.join(staging, ...packPath.split('/'));
      let stat;
      try {
        stat = await fsp.stat(file);
      } catch {
        throw new Error(`资源包缺少文件：${packPath}`);
      }
      if (!stat.isFile()) throw new Error(`资源包条目不是文件：${packPath}`);
      const diskSize = expected.encSize || expected.size;
      const diskSha = expected.encSha256 || expected.sha256;
      if (stat.size !== diskSize) throw new Error(`资源包文件大小不一致：${packPath}`);
      const actual = actualFiles.find((f) => f.path === packPath);
      if (actual && pf.sameSha256(actual.sha256, diskSha)) {
        index += 1;
        continue;
      }
      const sha = await pf.sha256File(file);
      if (!pf.sameSha256(sha, diskSha)) throw new Error(`资源包文件校验失败：${packPath}`);
      index += 1;
      if (index % 25 === 0 || index === total) {
        this._setProgress('verifying', 68 + (index / total) * 14, '正在校验资源包文件…');
      }
    }
    this._setProgress('verifying', 82, '资源包校验完成');
  }

  async _chooseLayerName(info) {
    const base = info.type === 'full' ? `base-${info.packVersion}` : `delta-${info.fromPackVersion}-${info.packVersion}`;
    let candidate = base;
    let counter = 2;
    for (;;) {
      if (!pf.isSafeLayerName(candidate)) throw new Error('无法生成资源包层目录名');
      const dir = path.join(this.paths.packsDir, candidate);
      if (!(await pathExists(dir))) return candidate;
      if (!this._isLayerReferenced(candidate)) {
        try {
          await fsp.rm(dir, { recursive: true, force: true });
          return candidate;
        } catch {
          /* fall through to suffix */
        }
      }
      candidate = `${base}-${counter}`;
      counter += 1;
    }
  }

  _isLayerReferenced(layerName) {
    if (!layerName) return false;
    if (this.effective && Array.isArray(this.effective.layers) && this.effective.layers.includes(layerName)) return true;
    for (const snap of this.history) {
      if (snap && snap.effective && Array.isArray(snap.effective.layers) && snap.effective.layers.includes(layerName)) {
        return true;
      }
    }
    return false;
  }

  async _confirmUnsigned(info) {
    const window = this._window();
    const options = {
      type: 'warning',
      title: '未签名资源包',
      message: `资源包 r${info.packVersion} 未签名`,
      detail: `packId: ${info.packId || 'unknown'}\n文件数: ${Object.keys(info.files).length}\n\n未签名资源包无法验证来源。仅在你信任该文件时继续导入。`,
      buttons: ['取消', '仍然导入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return result.response === 1;
  }

  // --------------------------------------------------------------- rollback

  async _rollbackInternal(reason) {
    while (this.history.length) {
      const snapshot = this.history[this.history.length - 1];
      let effectiveText;
      let effectiveBuffer;
      let nextActive;
      try {
        if (!snapshot || !snapshot.active || !snapshot.effective) throw new Error('历史快照无效');
        effectiveText = `${JSON.stringify(snapshot.effective, null, 2)}\n`;
        effectiveBuffer = Buffer.from(effectiveText, 'utf8');
        nextActive = { ...clone(snapshot.active), effectiveSha256: pf.sha256Buffer(effectiveBuffer) };
        await this._assertStatePair(nextActive, snapshot.effective, effectiveBuffer, { checkAll: true });
      } catch (err) {
        this.logger.warn(`[packs] discarding unusable rollback snapshot: ${err.message}`);
        this.history.pop();
        this._saveHistory();
        continue;
      }

      const previousEffectiveText = await readFileOptional(this.paths.effectiveFile);
      const previousActiveText = await readFileOptional(this.paths.activeFile);
      try {
        atomicWriteFile(this.paths.effectiveFile, effectiveText);
        atomicWriteFile(this.paths.activeFile, `${JSON.stringify(nextActive, null, 2)}\n`);
      } catch (err) {
        try {
          if (previousEffectiveText) atomicWriteFile(this.paths.effectiveFile, previousEffectiveText);
          if (previousActiveText) atomicWriteFile(this.paths.activeFile, previousActiveText);
        } catch {
          /* ignore */
        }
        throw new Error(`写入回滚状态失败：${err.message}`);
      }

      this.history.pop();
      this.active = nextActive;
      this.effective = clone(snapshot.effective);
      this._saveHistory();
      this.pendingUpdate = null;
      this._applyStateFromCurrent();
      this._gcLayers();
      this.logger.info(`[packs] rolled back to r${nextActive.packVersion} (${reason})`);
      return true;
    }
    this._applyStateFromCurrent();
    return false;
  }

  // ---------------------------------------------------------------- helpers

  _contentKey() {
    if (this._cachedContentKey) return this._cachedContentKey;
    const keyFile = path.join(this.paths.codeRoot, 'pack-key.bin');
    let masked;
    try {
      masked = fs.readFileSync(keyFile);
    } catch {
      throw new Error('客户端缺少资源包密钥');
    }
    if (masked.length !== 32) throw new Error('资源包密钥长度无效');
    this._cachedContentKey = Buffer.from(masked.map((byte) => byte ^ 0xa7));
    return this._cachedContentKey;
  }

  async _assertStatePair(active, effective, effectiveRaw, { checkAll = false } = {}) {
    if (!isPlainObject(active) || !isPlainObject(effective)) throw new Error('状态文件不是对象');
    const packVersion = toInt(active.packVersion);
    if (packVersion <= 0) throw new Error('active.packVersion 无效');
    if (toInt(effective.packVersion) !== packVersion) throw new Error('active/effective 版本不一致');
    if (!Array.isArray(active.layers) || !active.layers.length) throw new Error('active.layers 无效');
    for (const layer of active.layers) if (!pf.isSafeLayerName(layer)) throw new Error('active.layers 包含非法层名');
    if (!pf.isSafeLayerName(active.activeLayer)) throw new Error('active.activeLayer 无效');
    if (!active.layers.includes(active.activeLayer)) throw new Error('active.activeLayer 不在 layers 中');

    if (active.effectiveSha256) {
      const actual = pf.sha256Buffer(effectiveRaw);
      if (!pf.sameSha256(active.effectiveSha256, actual)) throw new Error('effective.json 哈希与 active.json 不一致');
    }

    if (!isPlainObject(effective.files)) throw new Error('effective.files 无效');
    if (!Array.isArray(effective.layers)) throw new Error('effective.layers 无效');
    for (const layer of effective.layers) if (!pf.isSafeLayerName(layer)) throw new Error('effective.layers 包含非法层名');
    if (effective.layers.length !== active.layers.length || active.layers.some((layer) => !effective.layers.includes(layer))) {
      throw new Error('active.layers 与 effective.layers 不一致');
    }
    const paths = Object.keys(effective.files);
    if (!paths.length) throw new Error('effective.files 为空');
    if (!effective.files['data.json']) throw new Error('effective.files 缺少 data.json');

    const folded = new Set();
    for (const [packPath, entry] of Object.entries(effective.files)) {
      if (pf.normalizePackPath(packPath) !== packPath) throw new Error(`effective 路径未规范化: ${packPath}`);
      if (!isPlainObject(entry)) throw new Error(`effective 条目无效: ${packPath}`);
      if (!pf.isSafeLayerName(entry.layer)) throw new Error(`effective 层名无效: ${packPath}`);
      if (!effective.layers.includes(entry.layer)) throw new Error(`effective 层未列出: ${packPath}`);
      if (!Number.isSafeInteger(Number(entry.size)) || Number(entry.size) < 0) throw new Error(`effective 大小无效: ${packPath}`);
      if (!pf.isSha256(entry.sha256)) throw new Error(`effective SHA-256 无效: ${packPath}`);
      const lower = packPath.toLowerCase();
      if (folded.has(lower)) throw new Error(`effective 存在大小写重复路径: ${packPath}`);
      folded.add(lower);
      if (checkAll) {
        const stat = await fsp.stat(path.join(this.paths.packsDir, entry.layer, ...packPath.split('/'))).catch(() => null);
        const diskSize = Number(entry.encSize || entry.size);
        if (!stat || !stat.isFile() || stat.size !== diskSize) {
          throw new Error(`资源包文件缺失或大小不一致: ${packPath}`);
        }
      }
    }
    const dataEntry = effective.files['data.json'];
    const dataFile = path.join(this.paths.packsDir, dataEntry.layer, 'data.json');
    const dataStat = await fsp.stat(dataFile).catch(() => null);
    const dataDiskSize = Number(dataEntry.encSize || dataEntry.size);
    if (!dataStat || !dataStat.isFile() || dataStat.size !== dataDiskSize) {
      throw new Error('资源包 data.json 缺失或大小不一致');
    }
    try {
      const raw = await fsp.readFile(dataFile);
      const plain = (dataEntry.encSize || dataEntry.encSha256)
        ? decryptPayload(raw, dataEntry, this._contentKey())
        : raw;
      const parsed = parseJsonText(plain.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.meta) throw new Error('missing meta');
    } catch (err) {
      throw new Error(`资源包 data.json 不是有效的 GTSP 数据: ${err.message}`);
    }

    for (const layer of effective.layers) {
      const dir = path.join(this.paths.packsDir, layer);
      const stat = await fsp.stat(dir).catch(() => null);
      if (!stat || !stat.isDirectory()) throw new Error(`资源包层目录缺失: ${layer}`);
    }
    return true;
  }

  _applyStateFromCurrent() {
    const active = this.active;
    this.state.setPackInfo({
      hasPack: !!active,
      packVersion: active ? toInt(active.packVersion) : 0,
      dataVersion: active ? String(active.dataVersion || '') : '',
      versionLabel: active ? String(active.versionLabel || '') : '',
      canRollback: this.history.length > 0,
    });
    const latest = this.state.snapshot().latestPackVersion || 0;
    this.state.setLatestPack({
      packUpdateAvailable: !!active && latest > 0 ? latest > toInt(active.packVersion) : latest > 0,
    });
  }

  async _loadHistory() {
    const data = await readJsonFile(this.paths.historyFile);
    if (!Array.isArray(data)) return [];
    return data
      .filter((snap) => snap && isPlainObject(snap.active) && isPlainObject(snap.effective))
      .slice(-HISTORY_LIMIT);
  }

  _saveHistory() {
    try {
      atomicWriteFile(this.paths.historyFile, `${JSON.stringify(this.history, null, 2)}\n`);
    } catch (err) {
      this.logger.warn(`[packs] cannot save history: ${err.message}`);
    }
  }

  async _recoverFromHistory() {
    while (this.history.length) {
      const snapshot = this.history[this.history.length - 1];
      let nextActive;
      let effectiveText;
      try {
        const buffer = Buffer.from(`${JSON.stringify(snapshot.effective, null, 2)}\n`, 'utf8');
        effectiveText = buffer.toString('utf8');
        nextActive = { ...clone(snapshot.active), effectiveSha256: pf.sha256Buffer(buffer) };
        await this._assertStatePair(nextActive, snapshot.effective, buffer, { checkAll: true });
        atomicWriteFile(this.paths.effectiveFile, effectiveText);
        atomicWriteFile(this.paths.activeFile, `${JSON.stringify(nextActive, null, 2)}\n`);
      } catch (err) {
        this.logger.warn(`[packs] history snapshot unusable: ${err.message}`);
        this.history.pop();
        this._saveHistory();
        continue;
      }
      this.history.pop();
      this._saveHistory();
      this.active = nextActive;
      this.effective = clone(snapshot.effective);
      this.logger.warn(`[packs] recovered active pack r${nextActive.packVersion} from history`);
      this._gcLayers();
      return true;
    }
    return false;
  }

  _gcLayers() {
    const referenced = new Set();
    if (this.effective && Array.isArray(this.effective.layers)) {
      for (const layer of this.effective.layers) referenced.add(layer);
    }
    for (const snap of this.history) {
      if (snap && snap.effective && Array.isArray(snap.effective.layers)) {
        for (const layer of snap.effective.layers) referenced.add(layer);
      }
    }
    let entries = [];
    try {
      entries = fs.readdirSync(this.paths.packsDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!pf.isSafeLayerName(entry.name)) continue;
      if (referenced.has(entry.name)) continue;
      try {
        fs.rmSync(path.join(this.paths.packsDir, entry.name), { recursive: true, force: true });
        this.logger.info(`[packs] removed unreferenced layer ${entry.name}`);
      } catch (err) {
        this.logger.warn(`[packs] cannot remove layer ${entry.name}: ${err.message}`);
      }
    }
  }

  async _cleanupStaging() {
    let entries = [];
    try {
      entries = await fsp.readdir(this.paths.stagingDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      try {
        await fsp.rm(path.join(this.paths.stagingDir, entry.name), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  async _cleanupDownloads() {
    let entries = [];
    try {
      entries = await fsp.readdir(this.paths.downloadsDir, { withFileTypes: true });
    } catch {
      return;
    }
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        const stat = await fsp.stat(path.join(this.paths.downloadsDir, entry.name));
        const age = now - stat.mtimeMs;
        const limit = entry.name.endsWith('.part') ? 7 * 24 * 3600 * 1000 : 30 * 24 * 3600 * 1000;
        if (age > limit) await fsp.unlink(path.join(this.paths.downloadsDir, entry.name));
      } catch {
        /* ignore */
      }
    }
  }

  _window() {
    const win = this.getWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  _setProgress(phase, percent, message, error = '') {
    this.state.setProgress({ busy: true, phase, percent, message, error });
  }

  _finish(phase, percent, message) {
    this.state.setProgress({ busy: false, phase, percent, message, error: '' });
  }

  _runTask(fn, { silent = false } = {}) {
    this._busy = true;
    this.state.setProgress({
      busy: true,
      phase: 'checking',
      percent: 0,
      message: silent ? '' : '正在处理…',
      error: '',
    });
    this._task = (async () => {
      try {
        await fn();
      } catch (err) {
        const message = err && err.message ? String(err.message) : '资源包操作失败';
        this.logger.error(`[packs] operation failed: ${err && err.stack ? err.stack : message}`);
        this.state.setProgress({ busy: false, phase: 'error', percent: 0, message: '', error: message });
      } finally {
        this._busy = false;
        if (this.state.getProgress().busy) {
          this.state.setProgress({ busy: false });
        }
      }
    })();
    return this.state.snapshot();
  }
}

module.exports = { PackManager, versionCompare };
