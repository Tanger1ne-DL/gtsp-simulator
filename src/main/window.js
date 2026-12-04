'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, shell } = require('electron');

const ALLOWED_ORIGIN = 'http://127.0.0.1:18765';

function isAllowedNavigation(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === ALLOWED_ORIGIN;
  } catch {
    return false;
  }
}

function openExternalSafe(url, logger) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      logger.warn(`[window] blocked external protocol: ${parsed.protocol}`);
      return false;
    }
    shell.openExternal(parsed.toString()).catch((err) => logger.warn(`[window] openExternal failed: ${err.message}`));
    return true;
  } catch {
    return false;
  }
}

function installNavigationGuards(win, { logger }) {
  const wc = win.webContents;

  wc.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
      logger.warn(`[window] blocked navigation: ${url}`);
    }
  });

  wc.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
      logger.warn(`[window] blocked redirect: ${url}`);
    }
  });

  wc.setWindowOpenHandler(({ url }) => {
    logger.info(`[window] window.open intercepted: ${url}`);
    openExternalSafe(url, logger);
    return { action: 'deny' };
  });

  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
    logger.warn('[window] blocked webview attachment');
  });
}

function installPermissionHandlers(win, { logger }) {
  const ses = win.webContents.session;
  try {
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      logger.warn(`[window] denied permission request: ${permission}`);
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    if (typeof ses.setDevicePermissionHandler === 'function') {
      ses.setDevicePermissionHandler(() => false);
    }
  } catch (err) {
    logger.warn(`[window] cannot install permission handlers: ${err.message}`);
  }
}

function createMainWindow({ preloadPath, windowState, logger, title = 'GTSP Simulator' }) {
  const bounds = windowState.state;
  const useTitleOverlay = process.platform === 'win32';
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title,
    backgroundColor: '#06090c',
    autoHideMenuBar: useTitleOverlay,
    ...(useTitleOverlay
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#06090c',
            symbolColor: '#bff9ff',
            height: 38,
          },
        }
      : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  });

  installNavigationGuards(win, { logger });
  installPermissionHandlers(win, { logger });

  win.once('ready-to-show', () => {
    if (windowState.isMaximized) win.maximize();
    if (windowState.isFullscreen) win.setFullScreen(true);
    win.show();
  });

  return win;
}

async function loadAppRoute(win, { hasPack, origin = ALLOWED_ORIGIN, logger }) {
  if (!win || win.isDestroyed()) return;
  const route = hasPack ? '/' : '/setup.html';
  const url = `${origin}${route}`;
  logger.info(`[window] loading ${url}`);
  await win.loadURL(url);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function showErrorPage(win, { errorPageFile, message, safeMode = false, logger }) {
  if (!win || win.isDestroyed()) return;
  const safeMessage = String(message || '本地服务启动失败').slice(0, 400);
  if (errorPageFile && fs.existsSync(errorPageFile)) {
    try {
      await win.loadFile(errorPageFile, { query: { reason: safeMessage, safe: safeMode ? '1' : '0' } });
      return;
    } catch (err) {
      logger.warn(`[window] cannot load error.html: ${err.message}`);
    }
  }
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>GTSP Simulator · 启动失败</title></head>
<body style="background:#06090c;color:#d8e2ea;font-family:Segoe UI,sans-serif;padding:48px">
<h1 style="font-size:22px">模拟器启动失败</h1>
<p style="color:#e05454">${escapeHtml(safeMessage)}</p>
<p style="opacity:.75">${safeMode ? '安全模式：已停止自动重新载入。请打开日志排查，或回滚资源包。' : '应用会继续尝试重启本地服务，成功后自动恢复。'}</p>
</body></html>`;
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  } catch (err) {
    logger.error(`[window] cannot load fallback error page: ${err.message}`);
  }
}

function showWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function toggleWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized()) win.hide();
  else showWindow(win);
}

module.exports = {
  ALLOWED_ORIGIN,
  isAllowedNavigation,
  openExternalSafe,
  createMainWindow,
  installNavigationGuards,
  installPermissionHandlers,
  loadAppRoute,
  showErrorPage,
  showWindow,
  toggleWindow,
};
