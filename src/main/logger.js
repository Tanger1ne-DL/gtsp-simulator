'use strict';

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

function formatLine(level, args) {
  const stamp = new Date().toISOString();
  let message;
  try {
    message = util.format(...args);
  } catch {
    message = args.map((a) => String(a)).join(' ');
  }
  return `[${stamp}] [${level}] ${message}\n`;
}

/**
 * Small rotating file logger. Synchronous appends are intentional: log
 * volume is low and this keeps ordering deterministic across modules.
 */
function createLogger({ dir, name = 'main', maxBytes = 2 * 1024 * 1024, maxFiles = 3, console: consoleEnabled = true } = {}) {
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const file = dir ? path.join(dir, `${name}.log`) : '';

  function rotate() {
    if (!file) return;
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size < maxBytes) return;
    try {
      const oldest = `${file}.${maxFiles}`;
      try {
        fs.unlinkSync(oldest);
      } catch {
        /* absent */
      }
      for (let i = maxFiles - 1; i >= 1; i -= 1) {
        const from = `${file}.${i}`;
        const to = `${file}.${i + 1}`;
        try {
          fs.renameSync(from, to);
        } catch {
          /* absent */
        }
      }
      fs.renameSync(file, `${file}.1`);
    } catch (err) {
      if (consoleEnabled) console.error('[logger] rotate failed:', err && err.message);
    }
  }

  function write(level, args) {
    const line = formatLine(level, args);
    if (consoleEnabled) {
      const sink = level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
      sink(line.trimEnd());
    }
    if (!file) return;
    try {
      rotate();
      fs.appendFileSync(file, line, 'utf8');
    } catch {
      /* logging must never break the app */
    }
  }

  const logger = {
    file,
    dir,
    debug: (...args) => write('DEBUG', args),
    info: (...args) => write('INFO', args),
    warn: (...args) => write('WARN', args),
    error: (...args) => write('ERROR', args),
    child(prefix) {
      return {
        file,
        dir,
        debug: (...args) => write('DEBUG', [prefix, ...args]),
        info: (...args) => write('INFO', [prefix, ...args]),
        warn: (...args) => write('WARN', [prefix, ...args]),
        error: (...args) => write('ERROR', [prefix, ...args]),
      };
    },
  };
  return logger;
}

module.exports = { createLogger };
