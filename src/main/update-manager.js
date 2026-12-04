'use strict';

const { app } = require('electron');

const MAX_NOTES_LENGTH = 4000;

function releaseNotesToString(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.slice(0, MAX_NOTES_LENGTH);
  if (Array.isArray(notes)) {
    return notes
      .map((item) => {
        if (!item) return '';
        if (typeof item === 'string') return item;
        return `v${item.version || '?'}\n${item.note || ''}`;
      })
      .filter(Boolean)
      .join('\n\n')
      .slice(0, MAX_NOTES_LENGTH);
  }
  return '';
}

function friendlyUpdateError(err) {
  const raw = String((err && (err.message || err)) || '应用更新失败');
  if (/ENOENT.*app-update\.yml/i.test(raw)) return '应用更新配置缺失，无法下载更新';
  if (/Cannot find channel|latest\.ya?ml|HTTP 404|status 404/i.test(raw)) {
    return '更新服务器未提供有效的 latest.yml';
  }
  if (/ERR_UPDATER_INVALID_VERSION/i.test(raw)) return '更新服务器返回的版本号无效';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::|timeout|网络/i.test(raw)) {
    return '无法连接应用更新服务器，请检查网络或更新源地址';
  }
  if (/ERR_UPDATER_INVALID_SIGNATURE/i.test(raw)) return '更新安装包签名校验失败';
  const firstLine = raw.split(/\r?\n/)[0].slice(0, 200);
  return `应用更新失败：${firstLine}`;
}

function normalizeFeedUrl(value) {
  const url = new URL(String(value).trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('应用更新地址只支持 http/https');
  if (/\/latest\.ya?ml$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/latest\.ya?ml$/i, '/');
  }
  if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`;
  return url.toString();
}

class UpdateManager {
  constructor({ state, config, logger, appVersion, portable }) {
    this.state = state;
    this.config = config;
    this.logger = logger;
    this.appVersion = appVersion;
    this.portable = !!portable;
    this.updater = null;
    this.ready = false;
    this._busy = false;
    this._operation = '';
    this._silent = false;
    this._downloaded = false;
    this._feedKey = '';
    this._currentInfo = null;
    this._manualUrl = '';
  }

  init() {
    try {
      // Lazy require keeps the app alive if the updater dependency is missing
      // or fails to initialize on an unusual platform.
      const { autoUpdater } = require('electron-updater');
      this.updater = autoUpdater;
    } catch (err) {
      this.logger.warn(`[update] electron-updater unavailable: ${err.message}`);
      this.state.setAppUpdate({
        available: false,
        version: '',
        notes: '应用更新组件不可用',
        downloaded: false,
        canInstall: false,
        manualUrl: '',
      });
      return;
    }

    const updater = this.updater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.disableWebInstaller = true;
    if (process.env.GTSP_FORCE_DEV_UPDATE === '1') updater.forceDevUpdateConfig = true;
    updater.logger = {
      info: (...args) => this.logger.info('[update]', ...args),
      warn: (...args) => this.logger.warn('[update]', ...args),
      error: (...args) => this.logger.error('[update]', ...args),
      debug: (...args) => this.logger.debug('[update]', ...args),
    };

    // Local unsigned builds must not fail because the installer lacks an
    // Authenticode publisher name. Set GTSP_REQUIRE_UPDATE_SIGNATURE=1 for
    // signed release builds to keep the default verifier.
    if (process.env.GTSP_REQUIRE_UPDATE_SIGNATURE !== '1' && 'verifyUpdateCodeSignature' in updater) {
      try {
        updater.verifyUpdateCodeSignature = async () => null;
      } catch (err) {
        this.logger.warn(`[update] cannot relax code-signature verification: ${err.message}`);
      }
    }

    updater.on('checking-for-update', () => {
      this.logger.info('[update] checking for app update');
    });
    updater.on('update-available', (info) => this._onAvailable(info));
    updater.on('update-not-available', (info) => this._onNotAvailable(info));
    updater.on('download-progress', (progress) => this._onProgress(progress));
    updater.on('update-downloaded', (info) => this._onDownloaded(info));
    updater.on('error', (err) => this._onError(err));

    this.ready = true;
  }

  checkAppUpdate({ silent = false } = {}) {
    if (this._busy) return this.state.snapshot();
    if (!silent && this.state.getProgress().busy) return this.state.snapshot();
    this._silent = !!silent;
    this._operation = 'check';
    this._busy = true;
    if (!silent) {
      this.state.setProgress({ busy: true, phase: 'checking', percent: 0, message: '正在检查应用更新…', error: '' });
    }

    (async () => {
      try {
        const feed = this._configuredFeed();
        if (!feed) {
          this._unavailable('未配置应用更新源', silent);
          return;
        }
        if (!app.isPackaged && process.env.GTSP_FORCE_DEV_UPDATE !== '1') {
          this._unavailable('开发模式下不检查应用更新', silent);
          return;
        }
        if (!this.ready) {
          throw new Error('应用更新组件不可用');
        }
        this._applyFeed(feed);
        this.state.setAppUpdate({
          available: false,
          version: '',
          notes: '正在检查更新…',
          downloaded: false,
          canInstall: false,
          manualUrl: '',
        });
        this._downloaded = false;
        this._currentInfo = null;
        this._manualUrl = '';
        const result = await this.updater.checkForUpdates();
        if (!result) this._unavailable('当前环境不支持应用自动更新', silent);
      } catch (err) {
        this._onError(err);
      } finally {
        this._busy = false;
        this._operation = '';
        if (!silent && this.state.getProgress().busy) {
          // update-available/update-not-available normally clear this; make
          // sure a missing event cannot leave the UI spinning forever.
          this.state.setProgress({ busy: false, phase: 'idle' });
        }
      }
    })();

    return this.state.snapshot();
  }

  downloadAppUpdate() {
    if (this._busy) return this.state.snapshot();
    if (this.state.getProgress().busy) return this.state.snapshot();

    if (this.portable) {
      const manual = this._manualUrl || (this._currentInfo && this._fileUrlFromInfo(this._currentInfo)) || this.config.getSettings().releaseHistoryUrl || '';
      this.state.setAppUpdate({ manualUrl: manual, canInstall: false, downloaded: false });
      this.state.setProgress({
        busy: false,
        phase: 'idle',
        percent: 0,
        message: manual ? '便携版请手动下载新版程序' : '便携版不支持自动更新，请从发布页下载新版',
        error: '',
      });
      return this.state.snapshot();
    }

    if (!this.ready) {
      this.state.setProgress({ busy: false, phase: 'error', message: '', error: '应用更新组件不可用' });
      return this.state.snapshot();
    }
    const au = this.state.getAppUpdate();
    if (!au.available) {
      this.state.setProgress({ busy: false, phase: 'error', message: '', error: '请先检查应用更新' });
      return this.state.snapshot();
    }
    if (au.downloaded) return this.state.snapshot();

    this._busy = true;
    this._operation = 'download';
    this._silent = false;
    this.state.setProgress({ busy: true, phase: 'downloading', percent: 0, message: '正在下载应用更新…', error: '' });

    (async () => {
      try {
        const feed = this._configuredFeed();
        if (!feed) throw new Error('未配置应用更新源');
        this._applyFeed(feed);
        await this.updater.downloadUpdate();
      } catch (err) {
        this._onError(err);
      } finally {
        this._busy = false;
        if (this._operation === 'download') this._operation = '';
      }
    })();

    return this.state.snapshot();
  }

  installAppUpdate() {
    if (this.portable) {
      this.state.setProgress({
        busy: false,
        phase: 'idle',
        percent: 0,
        message: '便携版不支持自动安装，请下载新版便携版',
        error: '',
      });
      return this.state.snapshot();
    }
    const au = this.state.getAppUpdate();
    if (!au.downloaded || !au.canInstall) {
      this.state.setProgress({ busy: false, phase: 'error', message: '', error: '应用更新尚未下载完成' });
      return this.state.snapshot();
    }
    if (!this.ready) {
      this.state.setProgress({ busy: false, phase: 'error', message: '', error: '应用更新组件不可用' });
      return this.state.snapshot();
    }
    this.state.setProgress({
      busy: false,
      phase: 'idle',
      percent: 100,
      message: '正在安装更新并重启…',
      error: '',
    });
    this.logger.info('[update] quitAndInstall requested');
    setTimeout(() => {
      try {
        this.updater.quitAndInstall(false, true);
      } catch (err) {
        this.logger.error(`[update] quitAndInstall failed: ${err.message}`);
        this.state.setProgress({ busy: false, phase: 'error', message: '', error: `安装更新失败：${err.message}` });
      }
    }, 350);
    return this.state.snapshot();
  }

  // ------------------------------------------------------------------ feed

  _configuredFeed() {
    const settings = this.config.getSettings();
    // An explicit URL (UI setting or GTSP_UPDATE_URL) wins over a default
    // GitHub provider baked into default-config.json.
    if (settings.appUpdateUrl) {
      try {
        return { provider: 'generic', url: normalizeFeedUrl(settings.appUpdateUrl) };
      } catch (err) {
        this.logger.warn(`[update] invalid app update URL: ${err.message}`);
        return null;
      }
    }
    if (settings.appUpdateProvider === 'github' && settings.appUpdateOwner && settings.appUpdateRepo) {
      return { provider: 'github', owner: settings.appUpdateOwner, repo: settings.appUpdateRepo };
    }
    const defaults = this.config.getDefaultConfig();
    const nested = defaults && defaults.appUpdate;
    if (nested && nested.provider === 'github' && nested.owner && nested.repo) {
      return { provider: 'github', owner: nested.owner, repo: nested.repo };
    }
    return null;
  }

  _applyFeed(feed) {
    const key = JSON.stringify(feed);
    if (key === this._feedKey) return;
    this.updater.setFeedURL(feed);
    this._feedKey = key;
    this.logger.info(`[update] feed configured: ${feed.provider}`);
  }

  _unavailable(notes, silent) {
    this.state.setAppUpdate({
      available: false,
      version: '',
      notes,
      downloaded: false,
      canInstall: false,
      manualUrl: '',
    });
    if (!silent) {
      this.state.setProgress({ busy: false, phase: 'idle', percent: 0, message: notes, error: '' });
    }
    this._busy = false;
  }

  _onAvailable(info) {
    const version = info && info.version ? String(info.version) : '';
    const notes = releaseNotesToString(info && info.releaseNotes);
    this._currentInfo = info;
    const manualUrl = this.portable ? this._fileUrlFromInfo(info) : '';
    this._manualUrl = manualUrl;
    this.state.setAppUpdate({
      available: true,
      version,
      notes,
      downloaded: false,
      canInstall: false,
      manualUrl,
    });
    if (!this._silent) {
      this.state.setProgress({
        busy: false,
        phase: 'idle',
        percent: 0,
        message: this.portable ? '发现新版本，请手动下载便携版' : `发现新版本 v${version}`,
        error: '',
      });
    }
    this._busy = false;
    this.logger.info(`[update] update available: v${version}${this.portable ? ' (portable/manual)' : ''}`);
  }

  _onNotAvailable(info) {
    const version = info && info.version ? String(info.version) : '';
    this.state.setAppUpdate({
      available: false,
      version: '',
      notes: version ? `已是最新版本（v${version}）` : '已是最新版本',
      downloaded: false,
      canInstall: false,
      manualUrl: '',
    });
    if (!this._silent) {
      this.state.setProgress({
        busy: false,
        phase: 'idle',
        percent: 0,
        message: '应用已是最新版本',
        error: '',
      });
    }
    this._busy = false;
    this._operation = '';
  }

  _onProgress(progress) {
    const percent = progress && Number.isFinite(Number(progress.percent)) ? Number(progress.percent) : 0;
    this.state.setProgress({
      busy: true,
      phase: 'downloading',
      percent,
      message: `正在下载应用更新… ${Math.round(percent)}%`,
      error: '',
    });
  }

  _onDownloaded(info) {
    this._downloaded = true;
    this.state.setAppUpdate({
      available: true,
      version: info && info.version ? String(info.version) : this.state.getAppUpdate().version,
      notes: releaseNotesToString(info && info.releaseNotes) || this.state.getAppUpdate().notes,
      downloaded: true,
      canInstall: !this.portable,
      manualUrl: this.portable ? this._manualUrl : '',
    });
    this.state.setProgress({
      busy: false,
      phase: 'idle',
      percent: 100,
      message: this.portable ? '更新已下载，请手动安装便携版' : '应用更新已下载，可安装并重启',
      error: '',
    });
    this._busy = false;
    this._operation = '';
    this.logger.info('[update] app update downloaded');
  }

  _onError(err) {
    const message = err && err.message ? String(err.message) : '应用更新失败';
    const friendly = friendlyUpdateError(err);
    this.logger.error(`[update] ${err && err.stack ? err.stack : message}`);
    if (this._silent) {
      this.state.setAppUpdate({ notes: `检查应用更新失败：${friendly}` });
    } else {
      this.state.setProgress({ busy: false, phase: 'error', percent: 0, message: '', error: friendly });
    }
    this._busy = false;
    this._operation = '';
  }

  _fileUrlFromInfo(info) {
    const files = info && Array.isArray(info.files) ? info.files : [];
    const portableFile = this.portable
      ? files.find((f) => f && f.url && /portable/i.test(String(f.url)))
      : null;
    const candidate = portableFile || files.find((f) => f && f.url) || null;
    if (!candidate) return '';
    const raw = String(candidate.url);
    if (/^https?:\/\//i.test(raw)) return raw;
    const settings = this.config.getSettings();
    if (settings.appUpdateUrl) {
      try {
        return new URL(raw, settings.appUpdateUrl).toString();
      } catch {
        /* fall through */
      }
    }
    if (settings.appUpdateProvider === 'github' && settings.appUpdateOwner && settings.appUpdateRepo) {
      return `https://github.com/${settings.appUpdateOwner}/${settings.appUpdateRepo}/releases`;
    }
    return raw;
  }
}

module.exports = { UpdateManager };
