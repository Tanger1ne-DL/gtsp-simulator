'use strict';

/**
 * Single source of truth for the exact window.GTSP.getState() shape
 * documented in docs/BRIDGE.md.
 */
class AppState {
  constructor({ appVersion, settings, portable }) {
    this._state = {
      platform: 'electron',
      appVersion: appVersion || '0.0.0',
      hasPack: false,
      packVersion: 0,
      dataVersion: '',
      versionLabel: '',
      canRollback: false,
      busy: false,
      phase: 'idle',
      percent: 0,
      message: '',
      error: '',
      latestPackVersion: 0,
      latestDataVersion: '',
      packUpdateAvailable: false,
      packNotes: '',
      settings: {
        packIndexUrl: '',
        appUpdateUrl: '',
        androidManifestUrl: '',
        allowUnsignedLocalPacks: false,
      },
      appUpdate: {
        available: false,
        version: '',
        notes: '',
        downloaded: false,
        canInstall: false,
        manualUrl: '',
      },
      portable: !!portable,
    };
    if (settings) this.setSettings(settings);
  }

  setSettings(settings) {
    this._state.settings = {
      packIndexUrl: String(settings.packIndexUrl || ''),
      appUpdateUrl: String(settings.appUpdateUrl || ''),
      androidManifestUrl: String(settings.androidManifestUrl || ''),
      allowUnsignedLocalPacks: settings.allowUnsignedLocalPacks !== false,
    };
  }

  setPackInfo({ hasPack, packVersion, dataVersion, versionLabel, canRollback }) {
    if (typeof hasPack === 'boolean') this._state.hasPack = hasPack;
    if (packVersion !== undefined) this._state.packVersion = Number(packVersion) || 0;
    if (dataVersion !== undefined) this._state.dataVersion = String(dataVersion || '');
    if (versionLabel !== undefined) this._state.versionLabel = String(versionLabel || '');
    if (canRollback !== undefined) this._state.canRollback = !!canRollback;
  }

  setLatestPack({ latestPackVersion, latestDataVersion, packUpdateAvailable, packNotes }) {
    if (latestPackVersion !== undefined) this._state.latestPackVersion = Number(latestPackVersion) || 0;
    if (latestDataVersion !== undefined) this._state.latestDataVersion = String(latestDataVersion || '');
    if (packUpdateAvailable !== undefined) this._state.packUpdateAvailable = !!packUpdateAvailable;
    if (packNotes !== undefined) this._state.packNotes = String(packNotes || '');
  }

  setProgress({ busy, phase, percent, message, error }) {
    if (busy !== undefined) this._state.busy = !!busy;
    if (phase !== undefined) this._state.phase = String(phase || 'idle');
    if (percent !== undefined) {
      const n = Number(percent);
      this._state.percent = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
    }
    if (message !== undefined) this._state.message = String(message || '');
    if (error !== undefined) this._state.error = String(error || '');
  }

  setAppUpdate(patch) {
    this._state.appUpdate = { ...this._state.appUpdate, ...(patch || {}) };
  }

  getAppUpdate() {
    return { ...this._state.appUpdate };
  }

  getProgress() {
    return {
      busy: this._state.busy,
      phase: this._state.phase,
      percent: this._state.percent,
      message: this._state.message,
      error: this._state.error,
    };
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this._state));
  }
}

module.exports = { AppState };
