'use strict';

const path = require('node:path');
const { app, dialog, session, shell } = require('electron');

const { APP_NAME, computePaths, ensureLayout } = require('./paths');
const { createLogger } = require('./logger');
const { ConfigStore } = require('./config');
const { AppState } = require('./state');
const { PackManager } = require('./pack-manager');
const { UpdateManager } = require('./update-manager');
const { ServerProcess } = require('./server-process');
const { BootWatchdog, RendererCrashGuard, MAX_BOOT_FAILURES } = require('./crash-recovery');
const { WindowStateKeeper } = require('./window-state');
const windowModule = require('./window');
const { createTray } = require('./tray');
const { buildMenu } = require('./menu');
const { registerIpc } = require('./ipc');

app.setName(APP_NAME);
// Keep Chromium's native high-DPI rendering on Windows instead of letting the
// compositor bitmap-scale the window on 2K/4K displays.
app.commandLine.appendSwitch('high-dpi-support', '1');

// Resolve portable/userData paths before the ready event so Chromium stores
// localStorage and caches in the correct place.
const paths = computePaths({ app });
app.setPath('userData', paths.userDataRoot);
ensureLayout(paths);
app.setAppLogsPath(paths.logsDir);

let logger = null;
let config = null;
let state = null;
let packManager = null;
let updateManager = null;
let serverProcess = null;
let mainWindow = null;
let windowState = null;
let tray = null;
let quitting = false;
let cleanupStarted = false;
let bootstrapStarted = false;
let safeMode = false;
let serverRetryTimer = null;
let serverRetryAttempt = 0;
let serverOperation = null;
let stableTimer = null;
let watchdog = null;
let crashGuard = null;
let autoCheckTimer = null;
let pendingSecondInstance = false;
let forcedRoute = '';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) windowModule.showWindow(mainWindow);
    else pendingSecondInstance = true;
  });
  app.whenReady().then(bootstrap).catch((err) => {
    const message = err && err.stack ? err.stack : String(err);
    if (logger) logger.error(`[main] bootstrap failed: ${message}`);
    else console.error(message);
    dialog.showErrorBox('GTSP Simulator 启动失败', message);
    app.quit();
  });
}

process.on('uncaughtException', (err) => {
  if (logger) logger.error(`[main] uncaught exception: ${err && err.stack ? err.stack : err}`);
  else console.error(err);
});

process.on('unhandledRejection', (err) => {
  if (logger) logger.error(`[main] unhandled rejection: ${err && err.stack ? err.stack : err}`);
  else console.error(err);
});

async function bootstrap() {
  if (bootstrapStarted) return;
  bootstrapStarted = true;

  logger = createLogger({ dir: paths.logsDir, name: 'main' });
  logger.info('==============================================');
  logger.info(`GTSP Simulator v${app.getVersion()} starting`);
  logger.info(`packaged=${app.isPackaged} portable=${paths.portable} portableWritable=${paths.portableWritable}`);
  logger.info(`codeRoot=${paths.codeRoot}`);
  logger.info(`runtimeRoot=${paths.runtimeRoot}`);
  logger.info(`userData=${paths.userDataRoot}`);

  config = new ConfigStore({
    defaultConfigFile: paths.defaultConfigFile,
    settingsFile: paths.settingsFile,
    env: process.env,
    logger,
  });
  config.reload();

  state = new AppState({
    appVersion: app.getVersion(),
    settings: config.getPublicSettings(),
    portable: paths.portable,
  });

  packManager = new PackManager({
    paths,
    state,
    config,
    logger,
    getWindow: () => mainWindow,
    afterPackChange,
    appVersion: app.getVersion(),
  });
  updateManager = new UpdateManager({
    state,
    config,
    logger,
    appVersion: app.getVersion(),
    portable: paths.portable,
  });
  updateManager.init();

  await packManager.init();

  crashGuard = new RendererCrashGuard({ logger });
  watchdog = new BootWatchdog({ file: paths.bootStateFile, logger });
  if (packManager.hasPack()) {
    const boot = watchdog.begin(packManager.getPackVersion());
    if (boot.shouldRollback) {
      logger.warn(`[main] ${MAX_BOOT_FAILURES} consecutive failed boots; attempting automatic rollback`);
      const rolled = await packManager.rollbackForRecovery('boot watchdog');
      if (rolled) {
        watchdog.reset();
        watchdog.watchPack(packManager.getPackVersion());
      }
    }
  } else {
    watchdog.reset();
  }

  windowState = new WindowStateKeeper({ file: paths.windowStateFile, logger });
  createWindow();
  registerIpc({ window: mainWindow, state, packManager, updateManager, config, logger, paths });
  installMenu();
  createTrayIfPossible();

  await startServerInitial();

  if (pendingSecondInstance) {
    pendingSecondInstance = false;
    windowModule.showWindow(mainWindow);
  }

  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) windowModule.showWindow(mainWindow);
  });

  scheduleAutoChecks();
}

function createWindow() {
  const preloadPath = path.join(__dirname, '..', 'preload', 'preload.js');
  mainWindow = windowModule.createMainWindow({
    preloadPath,
    windowState,
    logger,
    title: APP_NAME,
  });
  windowState.attach(mainWindow);

  mainWindow.on('close', (event) => {
    if (quitting) return;
    if (config && config.getFlag('closeToTray') && tray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    quitting = true;
  });

  mainWindow.on('closed', () => {
    clearTimeout(stableTimer);
    stableTimer = null;
    mainWindow = null;
  });

  const wc = mainWindow.webContents;

  wc.on('did-finish-load', () => {
    const url = wc.getURL();
    if (!url.startsWith(paths.origin)) return;
    try {
      if (new URL(url).pathname !== '/setup.html') forcedRoute = '';
    } catch {
      /* ignore */
    }
    clearTimeout(stableTimer);
    stableTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || quitting || safeMode) return;
      if (!wc.getURL().startsWith(paths.origin)) return;
      if (watchdog) watchdog.markSuccess();
      if (crashGuard) crashGuard.markStable();
      serverRetryAttempt = 0;
      logger.info(`[main] renderer stable at ${wc.getURL()}`);
    }, 8000);
  });

  wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || quitting) return;
    if (!String(validatedURL || '').startsWith(paths.origin)) return;
    clearTimeout(stableTimer);
    handleRendererFailure(`页面载入失败：${errorDescription || '未知错误'} (${errorCode})`)
      .catch((err) => logger.error(`[main] renderer failure handling failed: ${err.message}`));
  });

  wc.on('render-process-gone', (_event, details) => {
    if (quitting) return;
    const reason = details && details.reason ? details.reason : 'unknown';
    if (reason === 'clean-exit') return;
    clearTimeout(stableTimer);
    const result = crashGuard.noteCrash(reason, details && details.exitCode);
    if (watchdog) watchdog.recordFailure(`renderer ${reason}`);
    if (result.action === 'safe-mode') {
      safeMode = true;
      displayError('渲染进程多次崩溃，已进入安全模式。请打开日志排查或回滚资源包。', { safeMode: true })
        .catch((err) => logger.error(`[main] cannot show safe-mode page: ${err.message}`));
    } else {
      setTimeout(() => {
        if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
        loadCurrentRoute().catch((err) => logger.error(`[main] reload after crash failed: ${err.message}`));
      }, 900 * result.crashes);
    }
  });

  wc.on('unresponsive', () => {
    logger.warn('[window] renderer unresponsive');
  });
}

function installMenu() {
  buildMenu({
    window: () => mainWindow,
    isPackaged: app.isPackaged,
    logger,
    callbacks: {
      openPackManager,
      openLogs,
      openDataFolder,
      reload: () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
      },
      reloadHard: () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reloadIgnoringCache();
      },
      checkPackUpdates: () => {
        openUpdateCenter();
        packManager.checkPack();
      },
      checkAppUpdates: () => {
        openUpdateCenter();
        updateManager.checkAppUpdate();
      },
      importPack: () => {
        windowModule.showWindow(mainWindow);
        packManager.importPack();
      },
      rollbackPack: async () => {
        windowModule.showWindow(mainWindow);
        const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
        const options = {
          type: 'question',
          title: '回滚资源包',
          message: '确定回滚到上一个资源包版本吗？',
          buttons: ['取消', '回滚'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        };
        try {
          const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
          if (result.response === 1) packManager.rollbackPack();
        } catch (err) {
          logger.warn(`[main] rollback dialog failed: ${err.message}`);
        }
      },
      quit: () => {
        quitting = true;
        app.quit();
      },
    },
  });
}

function createTrayIfPossible() {
  tray = createTray({
    window: mainWindow,
    logger,
    tooltip: APP_NAME,
    callbacks: {
      toggleWindow: () => windowModule.toggleWindow(mainWindow),
      openPackManager,
      checkPackUpdates: () => {
        openUpdateCenter();
        packManager.checkPack();
      },
      checkAppUpdates: () => {
        openUpdateCenter();
        updateManager.checkAppUpdate();
      },
      openLogs,
      quit: () => {
        quitting = true;
        app.quit();
      },
    },
  });
}

function openPackManager() {
  windowModule.showWindow(mainWindow);
  safeMode = false;
  forcedRoute = '/setup.html';
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (serverProcess && serverProcess.started) {
    mainWindow.loadURL(`${paths.origin}/setup.html`).catch((err) => {
      logger.warn(`[main] cannot open setup page: ${err.message}`);
    });
  } else {
    displayError('本地服务尚未就绪，正在重试…').catch(() => {});
    scheduleServerRetry(600);
  }
}

function openUpdateCenter() {
  windowModule.showWindow(mainWindow);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  const url = wc.getURL();
  if (url.startsWith(paths.origin) && !url.includes('/setup.html')) {
    wc.executeJavaScript(
      "document.querySelector('[data-action=\"open-update\"]') && document.querySelector('[data-action=\"open-update\"]').click();",
      true,
    ).catch(() => {});
  } else if (url.startsWith(paths.origin) && url.includes('/setup.html')) {
    return;
  } else if (serverProcess && serverProcess.started) {
    safeMode = false;
    forcedRoute = '/setup.html';
    wc.loadURL(`${paths.origin}/setup.html`).catch(() => {});
  }
}

function openLogs() {
  shell.openPath(paths.logsDir).then((error) => {
    if (error) logger.warn(`[main] cannot open logs: ${error}`);
  }).catch((err) => logger.warn(`[main] cannot open logs: ${err.message}`));
}

function openDataFolder() {
  shell.openPath(paths.runtimeRoot).then((error) => {
    if (error) logger.warn(`[main] cannot open data folder: ${error}`);
  }).catch((err) => logger.warn(`[main] cannot open data folder: ${err.message}`));
}

async function loadCurrentRoute() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (safeMode) {
    await displayError('安全模式已启用：自动载入已暂停。请从菜单/托盘打开资源包管理或重启应用。', { safeMode: true });
    return;
  }
  if (forcedRoute) {
    await mainWindow.loadURL(`${paths.origin}${forcedRoute}`);
    return;
  }
  await windowModule.loadAppRoute(mainWindow, {
    hasPack: packManager.hasPack(),
    origin: paths.origin,
    logger,
  });
}

async function displayError(message, { safeMode: forceSafeMode = false } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (forceSafeMode) safeMode = true;
  await windowModule.showErrorPage(mainWindow, {
    errorPageFile: paths.errorPageFile,
    message,
    safeMode,
    logger,
  });
}

async function startServerInitial() {
  try {
    await ensureServerStarted();
  } catch (err) {
    await handleServerFailure(`本地服务启动失败：${err.message}`, { initial: true });
  }
}

async function ensureServerStarted() {
  if (quitting) throw new Error('应用正在退出');
  if (serverProcess && serverProcess.started) return;
  if (!serverProcess) {
    serverProcess = new ServerProcess({
      scriptPath: paths.serverScript,
      codeRoot: paths.codeRoot,
      runtimeRoot: paths.runtimeRoot,
      port: paths.port,
      logger,
      healthTimeoutMs: 12000,
    });
    serverProcess.on('unexpected-exit', ({ code }) => {
      if (quitting) return;
      handleServerFailure(`本地服务意外停止（退出码 ${code}）`)
        .catch((err) => logger.error(`[main] server failure handling failed: ${err.message}`));
    });
  }
  await serverProcess.startWithBackoff({
    attempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 4000,
    onAttempt: (attempt, total) => logger.info(`[main] starting local server (attempt ${attempt}/${total})`),
  });
  try {
    await loadCurrentRoute();
  } catch (err) {
    // did-fail-load owns renderer recovery; a route load failure must not be
    // mistaken for a server start failure (which would never re-load the page).
    logger.warn(`[main] initial page load failed: ${err.message}`);
  }
}

async function handleServerFailure(message, { initial = false } = {}) {
  if (quitting) return;
  logger.error(`[main] ${message}`);
  if (watchdog) watchdog.recordFailure(message);
  try {
    await displayError(`${message}\n应用会自动重试；如果刚更新过资源包，可从资源包管理回滚。`);
  } catch (err) {
    logger.warn(`[main] cannot show error page: ${err.message}`);
  }

  await maybeAutoRollback(message);

  if (!initial) {
    try {
      if (serverProcess) await serverProcess.stop();
    } catch {
      /* ignore */
    }
  }
  scheduleServerRetry(initial ? 1200 : 600);
}

function scheduleServerRetry(delayMs) {
  if (quitting || serverRetryTimer || serverOperation) return;
  const delay = delayMs || Math.min(30000, 1000 * 2 ** Math.min(serverRetryAttempt, 5));
  serverRetryAttempt += 1;
  logger.info(`[main] retrying local server in ${delay} ms`);
  serverRetryTimer = setTimeout(async () => {
    serverRetryTimer = null;
    await retryServer();
  }, delay);
}

async function retryServer() {
  if (quitting || serverOperation) return;
  serverOperation = (async () => {
    try {
      await ensureServerStarted();
      serverRetryAttempt = 0;
      logger.info('[main] local server recovered');
    } catch (err) {
      logger.warn(`[main] server retry failed: ${err.message}`);
      if (watchdog) watchdog.recordFailure(err.message);
      try {
        await displayError(`本地服务仍未恢复：${err.message}`);
      } catch (displayErr) {
        logger.warn(`[main] cannot show error page: ${displayErr.message}`);
      }
      await maybeAutoRollback(err.message);
      scheduleServerRetry();
    } finally {
      serverOperation = null;
    }
  })();
  await serverOperation;
}

async function maybeAutoRollback(reason) {
  if (!watchdog || !packManager || !packManager.hasPack()) return false;
  if ((watchdog.failures || 0) < MAX_BOOT_FAILURES) return false;
  logger.warn(`[main] ${MAX_BOOT_FAILURES} boot failures reached; rolling back resource pack`);
  const rolled = await packManager.rollbackForRecovery(reason);
  if (rolled) {
    watchdog.reset();
    watchdog.watchPack(packManager.getPackVersion());
  }
  return rolled;
}

async function handleRendererFailure(message) {
  if (quitting) return;
  logger.error(`[main] renderer failure: ${message}`);
  if (watchdog) watchdog.recordFailure(message);
  try {
    await displayError(`${message}\n正在重新启动本地服务并重试。`);
  } catch (err) {
    logger.warn(`[main] cannot show error page: ${err.message}`);
  }
  await maybeAutoRollback(message);
  try {
    if (serverProcess) await serverProcess.stop();
  } catch {
    /* ignore */
  }
  scheduleServerRetry(800);
}

async function afterPackChange(kind) {
  logger.info(`[main] resource pack change (${kind}); restarting local server and clearing HTTP cache`);
  forcedRoute = '';
  try {
    if (!serverProcess) throw new Error('本地服务未初始化');
    await serverProcess.restart();
  } catch (err) {
    try {
      await displayError(`资源包已${kind === 'rollback' ? '回滚' : '安装'}，但本地服务重启失败：${err.message}`);
    } catch {
      /* ignore */
    }
    scheduleServerRetry(800);
    throw err;
  }
  try {
    await session.defaultSession.clearCache();
  } catch (err) {
    logger.warn(`[main] clearCache failed: ${err.message}`);
  }
  if (watchdog) watchdog.watchPack(packManager.getPackVersion());
  await loadCurrentRoute();
}

function scheduleAutoChecks() {
  clearTimeout(autoCheckTimer);
  autoCheckTimer = setTimeout(() => {
    if (quitting) return;
    try {
      const settings = config.getSettings();
      if (settings.packIndexUrl && settings.autoCheckPackUpdates) {
        packManager.checkPack({ silent: true });
      }
      if ((settings.appUpdateUrl || settings.appUpdateProvider === 'github') && settings.autoCheckAppUpdates) {
        updateManager.checkAppUpdate({ silent: true });
      }
    } catch (err) {
      logger.warn(`[main] auto check failed: ${err.message}`);
    }
  }, 3000);
}

app.on('child-process-gone', (_event, details) => {
  if (logger) logger.warn(`[main] child process gone: ${JSON.stringify(details)}`);
});

app.on('window-all-closed', () => {
  if (quitting) {
    app.quit();
    return;
  }
  if (!tray) app.quit();
});

app.on('before-quit', (event) => {
  quitting = true;
  if (windowState) windowState.flush();
  if (watchdog && serverProcess && serverProcess.started && mainWindow && !mainWindow.isDestroyed()) {
    try {
      if (mainWindow.webContents.getURL().startsWith(paths.origin)) watchdog.markSuccess();
    } catch {
      /* ignore */
    }
  }
  if (cleanupStarted || !serverProcess) return;
  event.preventDefault();
  cleanupStarted = true;
  clearTimeout(serverRetryTimer);
  clearTimeout(autoCheckTimer);
  clearTimeout(stableTimer);
  serverProcess.stop()
    .catch((err) => logger.warn(`[main] server stop failed: ${err.message}`))
    .finally(() => {
      if (tray) {
        try {
          tray.destroy();
        } catch {
          /* ignore */
        }
      }
      app.quit();
    });
});
