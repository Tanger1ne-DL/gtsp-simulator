'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_BOOT_FAILURES = 3;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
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

/**
 * Persists boot attempts. A boot is marked "pending" until the shell has
 * stayed alive long enough to be considered healthy. Three consecutive
 * pending/crashed boots trigger a pack rollback.
 */
class BootWatchdog {
  constructor({ file, logger }) {
    this.file = file;
    this.logger = logger;
    this.failures = 0;
    this.pending = false;
    this.counted = false;
    this.packVersion = 0;
    this.load();
  }

  load() {
    const data = readJson(this.file);
    if (!data || typeof data !== 'object') return;
    this.failures = Number.isSafeInteger(data.failures) && data.failures >= 0 ? data.failures : 0;
    this.pending = data.pending === true;
    this.counted = data.counted === true;
    this.packVersion = Number(data.packVersion) || 0;
  }

  save() {
    try {
      writeJson(this.file, {
        failures: this.failures,
        pending: this.pending,
        counted: this.counted,
        packVersion: this.packVersion,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      this.logger.warn(`[watchdog] cannot persist boot state: ${err.message}`);
    }
  }

  /** Call once at startup, before the window is created. */
  begin(packVersion) {
    this.load();
    // If the previous boot ended without a recorded failure (hard kill), count
    // it now. A failure recorded during the previous run is not counted twice.
    if (this.pending && !this.counted && this.packVersion === packVersion) {
      this.failures += 1;
    }
    this.pending = true;
    this.counted = false;
    this.packVersion = Number(packVersion) || 0;
    this.save();
    if (this.failures > 0) this.logger.warn(`[watchdog] boot failure recorded (${this.failures}/${MAX_BOOT_FAILURES})`);
    return { failures: this.failures, shouldRollback: this.failures >= MAX_BOOT_FAILURES };
  }

  setPackVersion(packVersion) {
    this.packVersion = Number(packVersion) || 0;
    this.save();
  }

  /** Start watching a newly activated/rolled-back pack version. */
  watchPack(packVersion) {
    this.pending = true;
    this.counted = false;
    this.packVersion = Number(packVersion) || 0;
    this.save();
  }

  recordFailure(reason) {
    this.load();
    if (!this.counted) this.failures += 1;
    this.counted = true;
    this.pending = true;
    this.save();
    this.logger.warn(`[watchdog] failure ${this.failures}/${MAX_BOOT_FAILURES}: ${reason || 'unknown'}`);
    return { failures: this.failures, shouldRollback: this.failures >= MAX_BOOT_FAILURES };
  }

  markSuccess() {
    if (this.failures !== 0 || this.pending || this.counted) {
      this.failures = 0;
      this.pending = false;
      this.counted = false;
      this.save();
    }
  }

  reset() {
    this.failures = 0;
    this.pending = false;
    this.counted = false;
    this.save();
  }
}

/**
 * Renderer crash counter: reload once or twice, then stop auto-reloading and
 * show the error page (safe mode).
 */
class RendererCrashGuard {
  constructor({ logger, maxAutoReloads = 2 }) {
    this.logger = logger;
    this.maxAutoReloads = maxAutoReloads;
    this.crashes = 0;
    this.lastCrashAt = 0;
  }

  noteCrash(reason, details) {
    const now = Date.now();
    if (now - this.lastCrashAt > 10 * 60 * 1000) this.crashes = 0;
    this.lastCrashAt = now;
    this.crashes += 1;
    this.logger.error(`[crash] renderer gone (${reason}): ${details || ''} [${this.crashes}]`);
    if (this.crashes > this.maxAutoReloads) {
      return { action: 'safe-mode', crashes: this.crashes };
    }
    return { action: 'reload', crashes: this.crashes };
  }

  markStable() {
    this.crashes = 0;
  }
}

module.exports = { BootWatchdog, RendererCrashGuard, MAX_BOOT_FAILURES };
