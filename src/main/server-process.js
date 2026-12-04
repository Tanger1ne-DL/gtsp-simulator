'use strict';

const http = require('node:http');
const { EventEmitter } = require('node:events');
const { utilityProcess } = require('electron');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function httpHealth(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/healthz',
      method: 'GET',
      timeout: timeoutMs,
      headers: { Host: `127.0.0.1:${port}`, Connection: 'close' },
    }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total <= 64 * 1024) chunks.push(chunk);
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(null);
          return;
        }
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(json && json.ok === true && json.service === 'gtsp-local-server' ? json : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

function wireLines(stream, logger, level) {
  if (!stream) return;
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.trim()) logger[level](`[server] ${line}`);
    }
    if (buffer.length > 128 * 1024) buffer = '';
  });
  stream.on('error', () => {});
}

class ServerProcess extends EventEmitter {
  constructor({ scriptPath, codeRoot, runtimeRoot, port, logger, healthTimeoutMs = 20000 }) {
    super();
    this.scriptPath = scriptPath;
    this.codeRoot = codeRoot;
    this.runtimeRoot = runtimeRoot;
    this.port = port;
    this.logger = logger;
    this.healthTimeoutMs = healthTimeoutMs;
    this.child = null;
    this.stopping = false;
    this.started = false;
    this._starting = false;
    this._exitReason = '';
  }

  get isRunning() {
    return !!this.child;
  }

  async start() {
    if (this.child) await this.stop();
    this.stopping = false;
    this._starting = true;
    this._exitReason = '';

    this.logger.info(`[server] starting ${this.scriptPath} on 127.0.0.1:${this.port}`);
    const child = utilityProcess.fork(this.scriptPath, [], {
      env: {
        ...process.env,
        GTSP_CODE_ROOT: this.codeRoot,
        GTSP_RUNTIME_ROOT: this.runtimeRoot,
        GTSP_PORT: String(this.port),
        GTSP_PARENT_PID: String(process.pid),
      },
      cwd: this.runtimeRoot,
      stdio: 'pipe',
      serviceName: 'GTSP Local Server',
    });
    this.child = child;

    wireLines(child.stdout, this.logger, 'info');
    wireLines(child.stderr, this.logger, 'warn');

    let exited = false;
    let exitCode = null;
    child.on('exit', (code) => {
      exited = true;
      exitCode = code;
      const wasCurrent = this.child === child;
      if (wasCurrent) {
        this.child = null;
        this.started = false;
      }
      if (this.stopping) {
        this.logger.info(`[server] stopped (code ${code})`);
        return;
      }
      if (this._starting) {
        // start()/startWithBackoff() own the failure path while booting.
        this.logger.warn(`[server] exited during startup (code ${code})`);
        return;
      }
      this.logger.warn(`[server] exited unexpectedly (code ${code})`);
      this.emit('unexpected-exit', { code });
    });
    child.on('error', (type, location) => {
      this.logger.error(`[server] fatal error ${type} at ${location}`);
    });

    const deadline = Date.now() + this.healthTimeoutMs;
    let foreignHealth = 0;
    while (Date.now() < deadline) {
      if (exited) {
        throw new Error(`本地服务提前退出（退出码 ${exitCode}）`);
      }
      if (this.child !== child) throw new Error('本地服务启动被取消');
      const health = await httpHealth(this.port);
      if (health) {
        if (health.pid && child.pid && Number(health.pid) !== Number(child.pid)) {
          foreignHealth += 1;
          if (foreignHealth >= 3) {
            try {
              child.kill();
            } catch {
              /* ignore */
            }
            this.child = null;
            throw new Error(`端口 ${this.port} 已被其他进程占用`);
          }
        } else {
          this.started = true;
          this._starting = false;
          this.logger.info(`[server] healthy (pid ${health.pid || '?'})`);
          return health;
        }
      }
      await sleep(200);
    }

    if (this.child === child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      this.child = null;
    }
    throw new Error('本地服务启动超时');
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  async stop() {
    this.stopping = true;
    this.started = false;
    const child = this.child;
    this.child = null;
    if (!child) return;
    const exited = new Promise((resolve) => {
      child.once('exit', resolve);
    });
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    const timedOut = await Promise.race([
      exited.then(() => false),
      sleep(5000).then(() => true),
    ]);
    if (timedOut) {
      this.logger.warn('[server] graceful stop timed out; forcing kill');
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Start with exponential backoff. Emits 'attempt' before each try and
   * returns the health payload on success. Throws after all attempts.
   */
  async startWithBackoff({ attempts = 5, baseDelayMs = 500, maxDelayMs = 8000, onAttempt = null } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (this.stopping) throw new Error('本地服务已停止');
      try {
        if (onAttempt) onAttempt(attempt, attempts);
        return await this.start();
      } catch (err) {
        lastError = err;
        this.logger.warn(`[server] start attempt ${attempt}/${attempts} failed: ${err.message}`);
        if (attempt < attempts) {
          const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
          await sleep(delay);
        }
      }
    }
    throw lastError || new Error('本地服务启动失败');
  }
}

module.exports = { ServerProcess, httpHealth };
