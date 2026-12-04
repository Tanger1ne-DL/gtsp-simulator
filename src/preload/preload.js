'use strict';

/**
 * Sandboxed preload: exposes only the GTSP bridge documented in
 * docs/BRIDGE.md. No Node.js APIs, no ipcRenderer, no filesystem.
 */

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('GTSP', {
  available: true,
  platform: 'electron',

  getState: () => invoke('gtsp:get-state'),

  checkPack: () => invoke('gtsp:check-pack'),
  downloadPack: (url) => invoke('gtsp:download-pack', typeof url === 'string' ? url : ''),
  importPack: () => invoke('gtsp:import-pack'),
  importPackFile: (filePath) => invoke('gtsp:import-pack-file', typeof filePath === 'string' ? filePath : ''),
  findLocalPacks: () => invoke('gtsp:find-local-packs'),
  choosePackFolder: () => invoke('gtsp:choose-pack-folder'),
  showPackInFolder: (filePath) => invoke('gtsp:show-pack-in-folder', typeof filePath === 'string' ? filePath : ''),
  rollbackPack: () => invoke('gtsp:rollback-pack'),

  checkAppUpdate: () => invoke('gtsp:check-app-update'),
  downloadAppUpdate: () => invoke('gtsp:download-app-update'),
  installAppUpdate: () => invoke('gtsp:install-app-update'),

  setSettings: (patch) => invoke('gtsp:set-settings', patch && typeof patch === 'object' ? patch : {}),

  openExternal: (url) => invoke('gtsp:open-external', typeof url === 'string' ? url : ''),
  openLogs: () => invoke('gtsp:open-logs'),
  openMenu: () => invoke('gtsp:open-menu'),
});
