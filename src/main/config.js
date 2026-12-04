'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BUILTIN_DEFAULTS = {
  schemaVersion: 1,
  packIndexUrl: '',
  appUpdate: { provider: 'generic', url: '', releaseHistoryUrl: '', owner: '', repo: '' },
  androidManifestUrl: '',
  allowUnsignedLocalPacks: false,
  autoCheck: { pack: true, app: true },
  closeToTray: true,
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, override) {
  if (!isPlainObject(base)) base = {};
  if (!isPlainObject(override)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value);
    else out[key] = value;
  }
  return out;
}

function readJsonSync(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function atomicWriteFile(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* absent */
    }
    try {
      fs.renameSync(tmp, file);
    } catch {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }
}

function validateHttpUrl(value, field) {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text) return '';
  if (text.length > 2048) throw new Error(`${field}过长`);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`${field}不是有效的网址`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${field}只支持 http/https`);
  }
  return text;
}

function asBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

class ConfigStore {
  constructor({ defaultConfigFile, settingsFile, env = process.env, logger = console }) {
    this.defaultConfigFile = defaultConfigFile;
    this.settingsFile = settingsFile;
    this.env = env;
    this.logger = logger;
    this.defaults = BUILTIN_DEFAULTS;
    this.saved = {};
    this.settings = this._compute();
  }

  reload() {
    const defaults = readJsonSync(this.defaultConfigFile);
    this.defaults = defaults && isPlainObject(defaults) ? deepMerge(BUILTIN_DEFAULTS, defaults) : BUILTIN_DEFAULTS;
    const saved = readJsonSync(this.settingsFile);
    this.saved = saved && isPlainObject(saved) ? saved : {};
    this.settings = this._compute();
    return this.settings;
  }

  _compute() {
    const merged = deepMerge(this.defaults, this.saved);
    const appUpdate = isPlainObject(merged.appUpdate) ? merged.appUpdate : {};
    let packIndexUrl = merged.packIndexUrl != null ? merged.packIndexUrl : '';
    let appUpdateUrl = merged.appUpdateUrl != null ? merged.appUpdateUrl : appUpdate.url != null ? appUpdate.url : '';
    let androidManifestUrl = merged.androidManifestUrl != null ? merged.androidManifestUrl : '';

    for (const [envName, apply] of [
      ['GTSP_PACK_INDEX_URL', (v) => { packIndexUrl = v; }],
      ['GTSP_UPDATE_URL', (v) => { appUpdateUrl = v; }],
    ]) {
      const raw = this.env[envName];
      if (!raw) continue;
      try {
        apply(validateHttpUrl(raw, envName));
      } catch (err) {
        this.logger.warn(`[config] ignoring ${envName}: ${err.message}`);
      }
    }

    const validateOrEmpty = (value, label) => {
      try {
        return validateHttpUrl(value, label);
      } catch (err) {
        this.logger.warn(`[config] ${err.message}`);
        return '';
      }
    };
    packIndexUrl = validateOrEmpty(packIndexUrl, '资源包索引地址');
    appUpdateUrl = validateOrEmpty(appUpdateUrl, '应用更新地址');
    androidManifestUrl = validateOrEmpty(androidManifestUrl, 'Android 更新清单地址');

    const autoCheck = isPlainObject(merged.autoCheck) ? merged.autoCheck : {};
    return {
      packIndexUrl,
      appUpdateUrl,
      appUpdateProvider: String(appUpdate.provider || 'generic').toLowerCase() === 'github' ? 'github' : 'generic',
      appUpdateOwner: appUpdate.owner ? String(appUpdate.owner) : '',
      appUpdateRepo: appUpdate.repo ? String(appUpdate.repo) : '',
      releaseHistoryUrl: appUpdate.releaseHistoryUrl ? String(appUpdate.releaseHistoryUrl) : '',
      androidManifestUrl,
      allowUnsignedLocalPacks: asBool(merged.allowUnsignedLocalPacks, false),
      autoCheckPackUpdates: asBool(autoCheck.pack, asBool(merged.autoCheckPackUpdates, true)),
      autoCheckAppUpdates: asBool(autoCheck.app, asBool(merged.autoCheckAppUpdates, true)),
      closeToTray: asBool(merged.closeToTray, true),
    };
  }

  getSettings() {
    return { ...this.settings };
  }

  getPublicSettings() {
    const s = this.settings;
    return {
      packIndexUrl: s.packIndexUrl,
      appUpdateUrl: s.appUpdateUrl,
      androidManifestUrl: s.androidManifestUrl,
      // Extra field used by the setup/update UI. Not part of the minimal
      // BRIDGE state but harmless additive information.
      allowUnsignedLocalPacks: s.allowUnsignedLocalPacks,
    };
  }

  getFlag(name) {
    return this.settings[name];
  }

  getDefaultConfig() {
    return this.defaults;
  }

  /**
   * Persist a validated patch. Unknown keys are ignored. Throws a
   * user-facing (Chinese) Error on invalid values.
   */
  setSettings(patch) {
    if (!isPlainObject(patch)) throw new Error('设置格式无效');
    const saved = readJsonSync(this.settingsFile);
    const next = saved && isPlainObject(saved) ? { ...saved } : {};

    if (Object.prototype.hasOwnProperty.call(patch, 'packIndexUrl')) {
      next.packIndexUrl = validateHttpUrl(patch.packIndexUrl, '资源包索引地址');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'appUpdateUrl')) {
      next.appUpdateUrl = validateHttpUrl(patch.appUpdateUrl, '应用更新地址');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'androidManifestUrl')) {
      next.androidManifestUrl = validateHttpUrl(patch.androidManifestUrl, 'Android 更新清单地址');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'allowUnsignedLocalPacks')) {
      next.allowUnsignedLocalPacks = !!patch.allowUnsignedLocalPacks;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'autoCheckPackUpdates')) {
      next.autoCheck = { ...(isPlainObject(next.autoCheck) ? next.autoCheck : {}), pack: !!patch.autoCheckPackUpdates };
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'autoCheckAppUpdates')) {
      next.autoCheck = { ...(isPlainObject(next.autoCheck) ? next.autoCheck : {}), app: !!patch.autoCheckAppUpdates };
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'closeToTray')) {
      next.closeToTray = !!patch.closeToTray;
    }
    if (isPlainObject(patch.appUpdate)) {
      const appUpdate = { ...(isPlainObject(next.appUpdate) ? next.appUpdate : {}) };
      if (Object.prototype.hasOwnProperty.call(patch.appUpdate, 'url')) {
        appUpdate.url = validateHttpUrl(patch.appUpdate.url, '应用更新地址');
      }
      if (Object.prototype.hasOwnProperty.call(patch.appUpdate, 'provider')) {
        const p = String(patch.appUpdate.provider || '').toLowerCase();
        if (p && p !== 'generic' && p !== 'github') throw new Error('不支持的应用更新源类型');
        if (p) appUpdate.provider = p;
      }
      next.appUpdate = appUpdate;
    }

    atomicWriteFile(this.settingsFile, `${JSON.stringify(next, null, 2)}\n`);
    this.reload();
    return this.getPublicSettings();
  }
}

module.exports = { ConfigStore, BUILTIN_DEFAULTS, atomicWriteFile, validateHttpUrl, isPlainObject };
