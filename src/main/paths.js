'use strict';

/**
 * Filesystem layout for the GTSP Electron shell.
 *
 * Code (HTML/JS/CSS/default-config/public key) always lives outside the
 * resource-pack layers:
 *   dev      -> <repo>/web
 *   packaged -> <resources>/web
 *
 * Mutable state lives under a runtime root:
 *   installed -> app.getPath('userData')/runtime
 *   portable  -> <PORTABLE_EXECUTABLE_DIR>/data/runtime when writable
 *                otherwise app.getPath('userData')/runtime
 */

const path = require('node:path');
const fs = require('node:fs');

const APP_NAME = 'GTSP Simulator';
const SERVER_PORT = 18765;
const SERVER_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;

function isDirectoryWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.gtsp-write-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Compute all paths. Must be called after app.setName() so the default
 * userData directory is based on the friendly application name.
 */
function computePaths({ app, resourcesPath = process.resourcesPath, env = process.env, repoRoot } = {}) {
  const isPackaged = !!app.isPackaged;
  const defaultUserData = app.getPath('userData');
  const portableDir = env.PORTABLE_EXECUTABLE_DIR ? path.resolve(env.PORTABLE_EXECUTABLE_DIR) : '';
  const portable = !!portableDir;

  let userDataRoot = defaultUserData;
  let runtimeRoot = path.join(defaultUserData, 'runtime');
  let portableDataRoot = '';
  let portableWritable = false;

  if (portable) {
    portableDataRoot = path.join(portableDir, 'data');
    portableWritable = isDirectoryWritable(portableDataRoot);
    if (portableWritable) {
      userDataRoot = path.join(portableDataRoot, 'userData');
      runtimeRoot = path.join(portableDataRoot, 'runtime');
      isDirectoryWritable(userDataRoot);
    }
  }

  const root = repoRoot || path.resolve(__dirname, '..', '..');
  const codeRoot = isPackaged ? path.join(resourcesPath, 'web') : path.join(root, 'web');
  const serverScript = isPackaged ? path.join(resourcesPath, 'server', 'server.js') : path.join(root, 'server', 'server.js');

  return {
    appName: APP_NAME,
    port: SERVER_PORT,
    origin: SERVER_ORIGIN,
    isPackaged,
    portable,
    portableDir,
    portableDataRoot,
    portableWritable,
    defaultUserData,
    userDataRoot,
    runtimeRoot,
    codeRoot,
    serverScript,
    packsDir: path.join(runtimeRoot, 'packs'),
    downloadsDir: path.join(runtimeRoot, 'downloads'),
    stagingDir: path.join(runtimeRoot, 'staging'),
    logsDir: path.join(runtimeRoot, 'logs'),
    settingsFile: path.join(runtimeRoot, 'settings.json'),
    activeFile: path.join(runtimeRoot, 'active.json'),
    effectiveFile: path.join(runtimeRoot, 'effective.json'),
    historyFile: path.join(runtimeRoot, 'history.json'),
    bootStateFile: path.join(runtimeRoot, 'boot-state.json'),
    defaultConfigFile: path.join(codeRoot, 'default-config.json'),
    publicKeyFile: path.join(codeRoot, 'pack-public.pem'),
    windowStateFile: path.join(userDataRoot, 'window-state.json'),
    errorPageFile: path.join(codeRoot, 'error.html'),
  };
}

function ensureLayout(paths) {
  const dirs = [
    paths.userDataRoot,
    paths.runtimeRoot,
    paths.packsDir,
    paths.downloadsDir,
    paths.stagingDir,
    paths.logsDir,
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** True when `child` resolves inside `parent` (case-insensitive on Windows). */
function isInside(parent, child) {
  const parentResolved = path.resolve(parent);
  const childResolved = path.resolve(child);
  const rel = path.relative(parentResolved, childResolved);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

module.exports = {
  APP_NAME,
  SERVER_PORT,
  SERVER_ORIGIN,
  computePaths,
  ensureLayout,
  isDirectoryWritable,
  isInside,
};
