'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { screen } = require('electron');

const DEFAULT_STATE = {
  width: 1320,
  height: 860,
  x: undefined,
  y: undefined,
  maximized: false,
  fullscreen: false,
};

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STATE };
    const state = {
      width: Number.isFinite(parsed.width) ? Math.max(800, Math.round(parsed.width)) : DEFAULT_STATE.width,
      height: Number.isFinite(parsed.height) ? Math.max(600, Math.round(parsed.height)) : DEFAULT_STATE.height,
      x: Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined,
      y: Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined,
      maximized: parsed.maximized === true,
      fullscreen: parsed.fullscreen === true,
    };
    return ensureVisible(state);
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function ensureVisible(state) {
  const displays = screen.getAllDisplays();
  if (!displays.length) return state;
  const visible = displays.some((display) => {
    const area = display.workArea;
    const width = Math.min(state.width, area.width);
    const height = Math.min(state.height, area.height);
    if (state.x === undefined || state.y === undefined) return true;
    return state.x < area.x + area.width
      && state.x + width > area.x
      && state.y < area.y + area.height
      && state.y + height > area.y;
  });
  if (!visible) {
    state.x = undefined;
    state.y = undefined;
    state.width = Math.min(state.width, displays[0].workArea.width);
    state.height = Math.min(state.height, displays[0].workArea.height);
  }
  return state;
}

class WindowStateKeeper {
  constructor({ file, logger }) {
    this.file = file;
    this.logger = logger;
    this.state = readState(file);
    this._timer = null;
    this._window = null;
    this._bounds = null;
  }

  get isMaximized() {
    return this.state.maximized === true;
  }

  get isFullscreen() {
    return this.state.fullscreen === true;
  }

  attach(win) {
    this._window = win;
    const save = () => this._scheduleSave();
    win.on('resize', save);
    win.on('move', save);
    win.on('maximize', save);
    win.on('unmaximize', save);
    win.on('enter-full-screen', save);
    win.on('leave-full-screen', save);
    win.on('close', () => this.flush());
  }

  _scheduleSave() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 350);
  }

  flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const win = this._window;
    if (!win || win.isDestroyed()) return;
    const maximized = win.isMaximized();
    const fullscreen = win.isFullScreen();
    let bounds = this._bounds;
    if (!maximized && !fullscreen) {
      try {
        bounds = win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
      } catch {
        bounds = win.getBounds();
      }
      if (bounds) this._bounds = { ...bounds };
    }
    const state = {
      width: bounds && bounds.width ? Math.round(bounds.width) : this.state.width,
      height: bounds && bounds.height ? Math.round(bounds.height) : this.state.height,
      x: bounds && Number.isFinite(bounds.x) ? Math.round(bounds.x) : undefined,
      y: bounds && Number.isFinite(bounds.y) ? Math.round(bounds.y) : undefined,
      maximized,
      fullscreen,
    };
    this.state = state;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      try {
        fs.renameSync(tmp, this.file);
      } catch {
        try {
          fs.unlinkSync(this.file);
        } catch {
          /* ignore */
        }
        fs.renameSync(tmp, this.file);
      }
    } catch (err) {
      this.logger.warn(`[window-state] cannot save: ${err.message}`);
    }
  }
}

module.exports = { WindowStateKeeper, DEFAULT_STATE };
