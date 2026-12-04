'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, dialog, ipcMain, Menu, shell } = require('electron');

const { isAllowedNavigation } = require('./window');
const packDiscovery = require('./pack-discovery');

const CHANNELS = {
  getState: 'gtsp:get-state',
  checkPack: 'gtsp:check-pack',
  downloadPack: 'gtsp:download-pack',
  importPack: 'gtsp:import-pack',
  importPackFile: 'gtsp:import-pack-file',
  findLocalPacks: 'gtsp:find-local-packs',
  choosePackFolder: 'gtsp:choose-pack-folder',
  showPackInFolder: 'gtsp:show-pack-in-folder',
  rollbackPack: 'gtsp:rollback-pack',
  checkAppUpdate: 'gtsp:check-app-update',
  downloadAppUpdate: 'gtsp:download-app-update',
  installAppUpdate: 'gtsp:install-app-update',
  setSettings: 'gtsp:set-settings',
  openExternal: 'gtsp:open-external',
  openLogs: 'gtsp:open-logs',
  openMenu: 'gtsp:open-menu',
};

function clearUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed;
  } catch {
    return null;
  }
}

function isTrustedSender(event, { window, errorPageFile }) {
  if (!window || window.isDestroyed()) return false;
  const wc = event.sender;
  if (!wc || wc.id !== window.webContents.id) return false;
  const frame = event.senderFrame;
  const url = frame && frame.url ? frame.url : wc.getURL();
  if (isAllowedNavigation(url)) return true;
  const parsed = clearUrl(url);
  if (parsed && parsed.protocol === 'file:' && errorPageFile) {
    try {
      // eslint-disable-next-line global-require
      const { fileURLToPath } = require('node:url');
      return path.resolve(fileURLToPath(parsed)) === path.resolve(errorPageFile);
    } catch {
      return false;
    }
  }
  return false;
}

function registerIpc({ window, state, packManager, updateManager, config, logger, paths }) {
  const trustedOptions = { window, errorPageFile: paths.errorPageFile };

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event, trustedOptions)) {
        logger.warn(`[ipc] rejected ${channel} from untrusted sender`);
        throw new Error('拒绝来自未知页面的请求');
      }
      try {
        return await fn(...args);
      } catch (err) {
        logger.error(`[ipc] ${channel} failed: ${err && err.stack ? err.stack : err}`);
        throw err instanceof Error ? err : new Error(String(err));
      }
    });
  }

  handle(CHANNELS.getState, async () => state.snapshot());
  handle(CHANNELS.checkPack, async () => packManager.checkPack());
  handle(CHANNELS.downloadPack, async (url) => {
    const value = typeof url === 'string' ? url.trim().slice(0, 2048) : '';
    return packManager.downloadPack(value);
  });
  handle(CHANNELS.importPack, async () => packManager.importPack());
  handle(CHANNELS.importPackFile, async (filePath) => {
    if (typeof filePath !== 'string' || filePath.length > 4096) throw new Error('资源包路径无效');
    return packManager.importPack(filePath);
  });
  handle(CHANNELS.findLocalPacks, async () => {
    const result = await packDiscovery.findLocalPacks({ app, paths });
    logger.info(`[packs] local scan: ${result.scannedZips} zip(s), ${result.packs.length} pack(s)`);
    return result;
  });
  handle(CHANNELS.choosePackFolder, async () => {
    let result;
    try {
      const win = window && !window.isDestroyed() ? window : null;
      const options = {
        title: '选择包含 GTSP 资源包的文件夹',
        buttonLabel: '扫描此文件夹',
        properties: ['openDirectory'],
      };
      result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    } catch (err) {
      throw new Error(`无法打开文件夹选择器：${err.message}`);
    }
    if (result.canceled || !result.filePaths || !result.filePaths.length) {
      return { canceled: true, roots: [], scannedZips: 0, packs: [] };
    }
    return packDiscovery.findPacksInFolder({ folder: result.filePaths[0], paths });
  });
  handle(CHANNELS.showPackInFolder, async (filePath) => {
    if (typeof filePath !== 'string' || filePath.length > 4096) throw new Error('资源包路径无效');
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) throw new Error('资源包文件已不存在');
    shell.showItemInFolder(resolved);
  });
  handle(CHANNELS.rollbackPack, async () => packManager.rollbackPack());
  handle(CHANNELS.checkAppUpdate, async () => updateManager.checkAppUpdate());
  handle(CHANNELS.downloadAppUpdate, async () => updateManager.downloadAppUpdate());
  handle(CHANNELS.installAppUpdate, async () => updateManager.installAppUpdate());
  handle(CHANNELS.setSettings, async (patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置格式无效');
    let serialized;
    try {
      serialized = JSON.stringify(patch);
    } catch {
      throw new Error('设置格式无效');
    }
    if (serialized.length > 16 * 1024) throw new Error('设置内容过大');
    return packManager.setSettings(patch);
  });
  handle(CHANNELS.openExternal, async (url) => {
    if (typeof url !== 'string' || url.length > 4096) throw new Error('外部链接无效');
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('外部链接无效');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('只允许打开 http/https 链接');
    }
    await shell.openExternal(parsed.toString());
  });
  handle(CHANNELS.openLogs, async () => {
    const error = await shell.openPath(paths.logsDir);
    if (error) logger.warn(`[ipc] openPath logs failed: ${error}`);
  });
  handle(CHANNELS.openMenu, async () => {
    const menu = Menu.getApplicationMenu();
    if (!menu) return;
    const win = window && !window.isDestroyed() ? window : undefined;
    menu.popup({ window: win });
  });

  // Keep settings in sync if a config file changed externally and the UI
  // reads state again. (setSettings already updates both stores.)
  const originalGetState = state.snapshot.bind(state);
  state.snapshot = () => {
    state.setSettings(config.getPublicSettings());
    return originalGetState();
  };

  return { channels: CHANNELS, removeAll: () => Object.values(CHANNELS).forEach((c) => ipcMain.removeHandler(c)) };
}

module.exports = { CHANNELS, registerIpc };
