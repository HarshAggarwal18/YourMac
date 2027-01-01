'use strict';
/**
 * Client for the native helper (native/helper, yourmac-helper.exe).
 * Speaks its JSON-lines protocol, restarts it if it dies, and re-applies the
 * state YourMac asked for (AppBars, hidden taskbar, shortcuts) after a restart.
 */
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

function helperPath(app) {
  if (process.platform !== 'win32') return null;
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'native', 'yourmac-helper.exe')]
    : [
        path.join(__dirname, '..', 'build', 'native', 'yourmac-helper.exe'),
        path.join(__dirname, '..', 'native', 'helper', 'target', 'release', 'yourmac-helper.exe'),
      ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

class Helper extends EventEmitter {
  constructor(exe) {
    super();
    this.exe = exe;
    this.proc = null;
    this.next = 1;
    this.pending = new Map();
    this.stopping = false;
    this.restarts = [];
    this.ready = null;
  }

  start() {
    if (this.proc) return this.ready;
    this.stopping = false;
    const proc = spawn(this.exe, ['--serve'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc = proc;
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => this.onLine(line));
    proc.on('error', (err) => this.emit('log', `helper error: ${err.message}`));
    proc.on('exit', (code, signal) => this.onExit(proc, code, signal));
    proc.stdin.on('error', () => {});
    this.ready = this.call('hello', { ownPids: [process.pid] }, 8000);
    return this.ready;
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'helper error'));
    } else if (msg.event) {
      this.emit('event', msg.event, msg.data || {});
    }
  }

  onExit(proc, code, signal) {
    if (this.proc !== proc) return;
    this.proc = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('the helper stopped'));
    }
    this.pending.clear();
    if (this.stopping) return;
    // Crashed or was killed. Its watchdog has already restored Windows; start
    // a new one and let the shell re-apply its state, unless it keeps dying.
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < 60_000);
    this.restarts.push(now);
    this.emit('log', `helper exited (code ${code}, signal ${signal})`);
    if (this.restarts.length > 4) {
      this.emit('failed');
      return;
    }
    setTimeout(() => {
      if (this.stopping) return;
      this.start()
        .then(() => this.emit('restarted'))
        .catch(() => this.emit('failed'));
    }, 500 * this.restarts.length);
  }

  call(cmd, args = {}, timeout = 5000) {
    if (!this.proc) return Promise.reject(new Error('the helper is not running'));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`helper: ${cmd} timed out`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  /** Restores Windows and stops the helper. Resolves when it has exited. */
  async stop() {
    this.stopping = true;
    const proc = this.proc;
    if (!proc) return;
    const exited = new Promise((r) => proc.once('exit', r));
    try {
      await this.call('shutdown', {}, 3000);
    } catch {
      /* exiting anyway */
    }
    const t = setTimeout(() => proc.kill(), 3000);
    await exited;
    clearTimeout(t);
  }
}

/** `yourmac-helper.exe --restore`, for startup recovery and uninstall. */
function restoreSync(exe) {
  if (!exe) return;
  try {
    require('node:child_process').execFileSync(exe, ['--restore'], { windowsHide: true, timeout: 10_000, stdio: 'ignore' });
  } catch {
    /* best effort */
  }
}

module.exports = { Helper, helperPath, restoreSync };
