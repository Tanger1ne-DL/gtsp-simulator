'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Menu, Tray, nativeImage } = require('electron');

const EMBEDDED_ICON = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAYElEQVR4nGNg4+T5P5CYYdQBg9IBAjsbwZjLy4oqGGbeqANGHTDqgFEHjDpg1AGjDiDaAYQwNsfhsoAQJrtBguwIci2n2AHImO4OQHYEJWYMbQdQA486YNQBow4YcAcAAJH1OYAjr8RmAAAAAElFTkSuQmCC';

function loadTrayIcon(logger) {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'build', 'icon.png'),
    path.resolve(__dirname, '..', '..', 'build', 'icon.ico'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const image = nativeImage.createFromPath(candidate);
      if (!image.isEmpty()) return image.resize({ width: 16, height: 16 });
    } catch {
      /* try next */
    }
  }
  try {
    return nativeImage.createFromDataURL(`data:image/png;base64,${EMBEDDED_ICON}`);
  } catch (err) {
    logger.warn(`[tray] cannot build icon: ${err.message}`);
    return nativeImage.createEmpty();
  }
}

function createTray({ window, callbacks, logger, tooltip = 'GTSP Simulator' }) {
  let tray;
  try {
    tray = new Tray(loadTrayIcon(logger));
  } catch (err) {
    logger.warn(`[tray] cannot create tray: ${err.message}`);
    return null;
  }
  tray.setToolTip(tooltip);

  const menu = Menu.buildFromTemplate([
    {
      label: '显示 / 隐藏主窗口',
      click: () => callbacks.toggleWindow(),
    },
    { type: 'separator' },
    {
      label: '资源包管理',
      click: () => callbacks.openPackManager(),
    },
    {
      label: '检查资源包更新',
      click: () => callbacks.checkPackUpdates(),
    },
    {
      label: '检查应用更新',
      click: () => callbacks.checkAppUpdates(),
    },
    { type: 'separator' },
    {
      label: '打开日志',
      click: () => callbacks.openLogs(),
    },
    {
      label: '退出',
      click: () => callbacks.quit(),
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => callbacks.toggleWindow());
  tray.on('click', () => callbacks.toggleWindow());
  return tray;
}

module.exports = { createTray };
