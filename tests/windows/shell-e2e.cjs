/**
 * Shell mode, end to end, on a real Windows desktop (GitHub's windows-latest
 * runner in CI). Starts YourMac as the desktop with the native helper, then
 * drives it the way a person would: real mouse clicks on the Dock, real key
 * presses for the global shortcuts, Notepad as a real Windows program. It also
 * checks that the person's installed Windows apps stand in for YourMac's own
 * copies in Spotlight, Launchpad and the Dock, and open by their app id. Windows
 * state (foreground window, taskbar, work area) is read independently of
 * YourMac by tests/windows/input.ps1.
 *
 * Phase 2: real windows minimize into the Dock and come back out of it with the
 * Genie (played by the native helper; the host page records each result in
 * window.__yourmacDebug.genieLog), minimized windows get a Dock tile with their
 * picture, Windows apps bounce while they start, their icons are drawn full
 * size, and Windows' own minimize animation is off only while YourMac runs.
 * To make that last check mean something, a machine whose minimize animation
 * is off gets it turned on for this session (never saved) before YourMac
 * starts, and put back at the end.
 *
 * Prints one JSON line per check ({test, ok, detail}), screenshots as
 * {screenshot, jpeg} and a {summary} line: the format scripts/annotate-selftest.mjs
 * reads. Full-size screenshots go to ./shell-e2e/.
 *
 * Needs the Vite dev server (npm run dev) for the test hooks, which only exist
 * in development builds. On Linux the checks that need Windows are skipped.
 *
 *   node tests/windows/shell-e2e.cjs
 */
'use strict';
const { _electron } = require('@playwright/test');
const { spawn, execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.join(__dirname, '..', '..');
const OUT = process.env.E2E_OUT || path.join(ROOT, 'shell-e2e');
const DEV_URL = process.env.YOURMAC_DEV_URL || 'http://127.0.0.1:5173';
const IS_WIN = process.platform === 'win32';
const VK = { ctrl: 'A2', shift: 'A0', alt: 'A4', win: '5B', tab: '09', space: '20', esc: '1B', back: '08', d: '44', enter: '0D' };

fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = Date.now();
const counts = { passed: 0, failed: 0, skipped: 0 };
const emit = (o) => console.log(JSON.stringify(o));

class Skip extends Error {}
const skip = (why) => {
  throw new Skip(why);
};

async function check(name, fn, opts = {}) {
  if (opts.windowsOnly && !IS_WIN) {
    counts.skipped++;
    return emit({ test: name, ok: null, skipped: true, detail: 'needs Windows' });
  }
  try {
    const detail = await fn();
    counts.passed++;
    emit({ test: name, ok: true, detail: detail ?? '' });
    return true;
  } catch (err) {
    if (err instanceof Skip) {
      counts.skipped++;
      emit({ test: name, ok: null, skipped: true, detail: err.message });
    } else {
      counts.failed++;
      // What Windows had in front when it failed.
      let state = `\nlog: ${JSON.stringify(logTail.filter((l) => !l.startsWith('[vite]')).slice(-30))}`;
      if (IS_WIN) {
        const fg = await input.cmd('fg').catch((e) => e.message);
        const z = await input.cmd('windows').catch((e) => e.message);
        state += `\nforeground: ${JSON.stringify(fg)}\nwindows front to back: ${JSON.stringify(z.windows || z)}`;
      }
      emit({ test: name, ok: false, detail: `${String((err && err.stack) || err).slice(0, 7000)}${state}`.slice(0, 11000) });
    }
    return false;
  }
}

/** Polls fn until it returns something truthy. */
async function until(what, fn, timeout = 8000, every = 150) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(every);
  }
  const why = last instanceof Error ? last.message : last === undefined ? '' : JSON.stringify(last);
  throw new Error(`timed out after ${timeout} ms waiting for ${what}${why ? ` (last: ${why.slice(0, 300)})` : ''}`);
}

// ----------------------------------------------------------------- Windows side

class Input {
  constructor() {
    this.queue = [];
    if (!IS_WIN) return;
    this.proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'input.ps1')], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const next = this.queue.shift();
      if (next) next(line);
    });
  }
  cmd(line, timeout = 45000) {
    if (!this.proc) return Promise.reject(new Error('the input driver needs Windows'));
    return new Promise((resolve, reject) => {
      let late = false;
      // A late answer still arrives in order: it must be dropped, not handed to the next command.
      const t = setTimeout(() => {
        late = true;
        reject(new Error(`input driver timed out on "${line}"`));
      }, timeout);
      this.queue.push((out) => {
        clearTimeout(t);
        if (late) return;
        try {
          const o = JSON.parse(out);
          if (o.error) reject(new Error(`input driver: ${o.error}`));
          else resolve(o);
        } catch {
          reject(new Error(`input driver said: ${out}`));
        }
      });
      this.proc.stdin.write(`${line}\n`);
    });
  }
  chord(...names) {
    return this.cmd(`chord ${names.map((n) => VK[n] || n).join('+')}`);
  }
  close() {
    this.proc?.stdin.end();
  }
}

// ----------------------------------------------------------------- YourMac side

let app = null;
let host = null;
let info = null;
const input = new Input();

// Everything YourMac's main process and pages print, for diagnosing failures.
const logFile = path.join(OUT, 'electron.log');
const logTail = [];
function logLine(line) {
  fs.appendFileSync(logFile, `${line}\n`);
  logTail.push(line);
  if (logTail.length > 200) logTail.shift();
}

/** Starts the Vite dev server unless one is already answering. It lives as long as this test. */
let vite = null;
const reachable = (url) =>
  fetch(url).then(
    (r) => r.ok,
    () => false,
  );
async function ensureDevServer() {
  if (await reachable(DEV_URL)) return 'already running';
  const port = new URL(DEV_URL).port || '5173';
  vite = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', port, '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [vite.stdout, vite.stderr]) readline.createInterface({ input: stream }).on('line', (l) => logLine(`[vite] ${l}`));
  await until('the dev server', () => reachable(DEV_URL), 90000, 500);
  return 'started';
}

async function launch() {
  app = await _electron.launch({
    // Linux CI containers run as root, where Chromium needs --no-sandbox.
    args: IS_WIN ? ['.'] : ['.', '--no-sandbox'],
    cwd: ROOT,
    env: { ...process.env, YOURMAC_SHELL: '1', YOURMAC_DEV_URL: DEV_URL, YOURMAC_DEBUG_INPUT: '1' },
    timeout: 90000,
  });
  const proc = app.process();
  for (const stream of [proc.stdout, proc.stderr]) {
    if (stream) readline.createInterface({ input: stream }).on('line', (l) => logLine(`[main] ${l}`));
  }
  const watch = (page) => {
    page.on('console', (m) => logLine(`[page ${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logLine(`[page error] ${e.message}`));
  };
  app.windows().forEach(watch);
  app.on('window', watch);
  try {
    host = await until('the host page', async () => (await pages()).find((p) => p.host)?.page, 120000, 500);
    await until('the desktop', () => H(() => window.__yourmacDebug?.system.getState().phase === 'desktop'), 30000);
    info = await H(() => window.yourmac.desktop.info());
  } catch (err) {
    throw new Error(`${err.message}\n${JSON.stringify(await diagnose().catch((e) => String(e)))}`);
  }
}

/** What YourMac looks like when it did not come up as expected. */
async function diagnose() {
  const windows = await app
    .evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => ({
        url: w.webContents.getURL().slice(0, 120),
        frame: w.webContents.mainFrame.name,
        visible: w.isVisible(),
        bounds: w.getBounds(),
        loading: w.webContents.isLoading(),
        crashed: w.webContents.isCrashed(),
      })),
    )
    .catch((e) => `main process: ${e.message}`);
  const pagesSeen = [];
  for (const page of app.windows()) {
    pagesSeen.push({
      url: page.url().slice(0, 120),
      state: await page
        .evaluate(() => ({ name: window.name, mode: window.yourmac?.mode, ready: document.readyState, root: document.getElementById('root')?.childElementCount }))
        .catch((e) => `evaluate failed: ${e.message.slice(0, 200)}`),
    });
  }
  await screenshot('00-failed-start').catch(() => undefined);
  const helperExe = path.join(ROOT, 'build', 'native', 'yourmac-helper.exe');
  return { helperBuilt: fs.existsSync(helperExe), windows, pages: pagesSeen, log: logTail.slice(-25) };
}

async function pages() {
  const out = [];
  for (const page of app.windows()) {
    const p = await page
      .evaluate(() => ({ name: window.name, surface: document.documentElement.dataset.surface || '', host: !!window.__yourmacDebug }))
      .catch(() => null);
    if (p) out.push({ page, ...p });
  }
  return out;
}

const H = (fn, arg) => host.evaluate(fn, arg);
const store = (expr) => host.evaluate(`(() => { const d = window.__yourmacDebug; return (${expr}); })()`);
const primaryId = () => String(info.displays.find((d) => d.primary)?.id ?? info.displays[0].id);
const surface = async (kind) => {
  const name = `surface:${kind}:${primaryId()}`;
  return until(name, async () => (await pages()).find((p) => p.name === name)?.page, 10000);
};

/** Centre of the element, in physical screen pixels, for a real mouse click. */
async function screenPoint(page, selector) {
  const p = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(window.screenX + r.left + r.width / 2), y: Math.round(window.screenY + r.top + r.height / 2) };
  }, selector);
  if (!p) throw new Error(`nothing matches ${selector}`);
  return app.evaluate(({ screen }, pt) => (process.platform === 'win32' ? screen.dipToScreenPoint(pt) : pt), p);
}

/**
 * Moves the real pointer onto the element (so the Dock magnifies and takes the
 * mouse), then clicks it. beforeClick runs once the pointer rests there.
 */
async function osClick(page, selector, beforeClick) {
  let p = await screenPoint(page, selector);
  await input.cmd(`move ${p.x} ${p.y}`);
  await sleep(450);
  if (beforeClick) await beforeClick();
  p = await screenPoint(page, selector);
  await input.cmd(`click ${p.x} ${p.y}`);
  return p;
}

/**
 * Captures the primary screen at full size. The picture stays in the main
 * process under `id` (publishGrab() turns it into a screenshot); returned are
 * its 64x48 sample, comparable with other grab() samples, and when the capture
 * was asked for and answered.
 */
async function grab(id) {
  const t0 = Date.now();
  const cells = await app.evaluate(async ({ desktopCapturer, screen }, key) => {
    const d = screen.getPrimaryDisplay();
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
    if (!src) return null;
    if (!globalThis.__e2eGrabs) globalThis.__e2eGrabs = new Map();
    globalThis.__e2eGrabs.set(key, src.thumbnail);
    return [...src.thumbnail.resize({ width: 64, height: 48 }).toBitmap()];
  }, id);
  return { id, cells, t0, t1: Date.now() };
}

/** Saves a grab() picture as the screenshot `name` (full PNG in OUT, small JPEG for the annotations) and lets it go. */
async function publishGrab(id, name) {
  const shot = await app.evaluate((_e, key) => {
    const img = globalThis.__e2eGrabs && globalThis.__e2eGrabs.get(key);
    if (!img) return null;
    globalThis.__e2eGrabs.delete(key);
    // Annotations carry at most 4096 characters: keep the small copy within three of them.
    let small = null;
    for (const width of [480, 400, 320, 256]) {
      for (const quality of [50, 40, 30]) {
        const jpeg = img.resize({ width }).toJPEG(quality);
        if (jpeg.length <= 9000) {
          small = jpeg;
          break;
        }
      }
      if (small) break;
    }
    return {
      png: img.toPNG().toString('base64'),
      jpeg: small ? small.toString('base64') : null,
      preview: img.resize({ width: 800 }).toJPEG(60).toString('base64'),
    };
  }, id);
  if (!shot) return false;
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(shot.png, 'base64'));
  emit({ screenshot: name, jpeg: shot.jpeg, preview: shot.preview });
  return true;
}

/** Lets go of every grab() picture that was not published. */
const dropGrabs = () => app.evaluate(() => globalThis.__e2eGrabs && globalThis.__e2eGrabs.clear()).catch(() => undefined);

async function screenshot(name) {
  const g = await grab(`screenshot:${name}`);
  if (g.cells) await publishGrab(g.id, name);
}

/**
 * A 64x48 sample of what is really on the primary screen (RGBA). Comparing two
 * tells whether an overlay YourMac reports as open was actually drawn.
 */
const CELLS_W = 64;
const CELLS_H = 48;
const screenCells = () =>
  app.evaluate(async ({ desktopCapturer, screen }) => {
    const d = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 64, height: 48 } });
    const src = sources.find((x) => x.display_id === String(d.id)) || sources[0];
    return src ? [...src.thumbnail.resize({ width: 64, height: 48 }).toBitmap()] : null;
  });
/**
 * Share of the screen that visibly changed between two screenCells() (or two
 * grab()) samples; with a region (cellRegion()), the share of that part of it.
 */
function changedShare(a, b, region) {
  if (!a || !b || a.length !== b.length) return null;
  const { x0, y0, x1, y1 } = region || { x0: 0, y0: 0, x1: CELLS_W, y1: a.length / 4 / CELLS_W };
  let n = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * CELLS_W + x) * 4;
      total++;
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 48) n++;
    }
  }
  return total ? n / total : null;
}
/** A rect in physical screen pixels ({x,y,w,h}) as the range of sample cells it covers on the primary display `scr`. */
function cellRegion(r, scr) {
  const fx = (x) => Math.min(CELLS_W, Math.max(0, ((x - scr.x) / scr.w) * CELLS_W));
  const fy = (y) => Math.min(CELLS_H, Math.max(0, ((y - scr.y) / scr.h) * CELLS_H));
  return { x0: Math.floor(fx(r.x)), y0: Math.floor(fy(r.y)), x1: Math.ceil(fx(r.x + r.w)), y1: Math.ceil(fy(r.y + r.h)) };
}
/** Throws if an overlay changed less than 1.5% of the screen (a Spotlight panel is about 5%). */
function mustHaveDrawn(what, share) {
  if (share !== null && share < 0.015) throw new Error(`${what} reported open, but only ${(share * 100).toFixed(1)}% of the screen changed: it was not drawn`);
}

/** The last keys Chromium received for bars and overlays (YOURMAC_DEBUG_INPUT). */
const keysSeen = (n = 8) => logTail.filter((l) => l.includes('[input]')).slice(-n);

/** Every surface window as Electron sees it, and whether Windows has it in the always-on-top band. */
async function surfaceStates() {
  const electron = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((w) => w.webContents.mainFrame.name.startsWith('surface:'))
      .map((w) => ({
        frame: w.webContents.mainFrame.name,
        title: w.getTitle(),
        bounds: w.getBounds(),
        visible: w.isVisible(),
        onTop: w.isAlwaysOnTop(),
        focused: w.isFocused(),
      })),
  );
  if (!IS_WIN) return electron;
  const z = (await input.cmd('windows')).windows || [];
  return electron.map((e) => {
    const i = z.findIndex((w) => w.title === e.title);
    return { ...e, osTopmost: i >= 0 ? z[i].topmost : null, zIndex: i };
  });
}

/** Rejects if p takes longer than ms, so one stuck call cannot use up the job's time. */
const withTimeout = (p, ms, what) =>
  Promise.race([p, sleep(ms).then(() => Promise.reject(new Error(`${what} took over ${ms} ms`)))]);
const settle = (p, ms, what) => withTimeout(p, ms, what).catch((e) => ({ error: e.message }));

/** Counts requestAnimationFrame callbacks for ms: Chromium runs them once per frame it draws. */
const countFrames = (page, ms = 500) =>
  page
    ? settle(
        page.evaluate(
          (wait) =>
            new Promise((resolve) => {
              let frames = 0;
              const tick = () => {
                frames++;
                if (frames < 1000) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
              setTimeout(() => resolve(frames), wait);
            }),
          ms,
        ),
        ms + 3000,
        'counting frames',
      )
    : 'no page';

const OVERLAY_WINDOW = `BrowserWindow.getAllWindows().find((x) => x.webContents.mainFrame.name.startsWith('surface:overlay:'))`;

/**
 * Why an overlay did not react: what the page reports (visible, focused,
 * drawing), which window Windows and Electron each give the keys to, the keys
 * Chromium received, whether frames flow in the overlay compared with the Dock
 * and while the main process forces redraws, Chromium's own picture of the
 * page, and last (it changes state) whether Esc handed straight to Chromium
 * closes it. Every step has a time limit.
 */
async function overlayDiag(label) {
  const overlay = await surface('overlay').catch(() => null);
  const dock = await surface('dock').catch(() => null);
  const page = overlay
    ? await settle(
        overlay.evaluate(() => ({
          visibility: document.visibilityState,
          hasFocus: document.hasFocus(),
          active: document.activeElement ? `${document.activeElement.tagName}.${document.activeElement.className}` : null,
          elements: document.body ? document.body.querySelectorAll('*').length : 0,
        })),
        3000,
        'reading the overlay page',
      )
    : 'no overlay page';
  const [overlayFrames, dockFrames] = await Promise.all([countFrames(overlay), countFrames(dock)]);
  const framesWhileRedrawing = overlay
    ? await settle(
        (async () => {
          await overlay.evaluate(() => {
            window.__ymFrames = 0;
            const tick = () => {
              window.__ymFrames++;
              if (window.__ymFrames < 1000) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
          await app.evaluate(async ({ BrowserWindow }, find) => {
            const w = new Function('BrowserWindow', `return ${find}`)(BrowserWindow);
            for (let i = 0; w && i < 30; i++) {
              w.webContents.invalidate();
              await new Promise((r) => setTimeout(r, 16));
            }
          }, OVERLAY_WINDOW);
          return overlay.evaluate(() => window.__ymFrames);
        })(),
        5000,
        'counting frames while redrawing',
      )
    : null;
  const electronFocus = await settle(
    app.evaluate(({ BrowserWindow }) => {
      const name = (w) => w.webContents.mainFrame.name || 'host';
      const f = BrowserWindow.getFocusedWindow();
      return {
        focusedWindow: f ? name(f) : null,
        focusedContents: BrowserWindow.getAllWindows().filter((w) => w.webContents.isFocused()).map(name),
      };
    }),
    3000,
    'reading Electron focus',
  );
  const fg = IS_WIN ? await input.cmd('fg', 5000).catch((e) => ({ error: e.message })) : null;
  const shot = await settle(
    app.evaluate(async ({ BrowserWindow }, find) => {
      const w = new Function('BrowserWindow', `return ${find}`)(BrowserWindow);
      if (!w) return null;
      const img = await w.webContents.capturePage();
      if (img.isEmpty()) return { empty: true };
      for (const width of [400, 320, 256]) {
        for (const quality of [50, 35]) {
          const jpeg = img.resize({ width }).toJPEG(quality);
          if (jpeg.length <= 9000) return { jpeg: jpeg.toString('base64') };
        }
      }
      return { tooBig: true };
    }, OVERLAY_WINDOW),
    5000,
    'capturing the overlay page',
  );
  if (shot && shot.jpeg) emit({ screenshot: `${label}-overlay-page`, jpeg: shot.jpeg });
  const surfaces = await settle(surfaceStates(), 8000, 'reading surface states');
  // Read before the steps below, which show up in the same log.
  const keys = logTail.filter((l) => l.includes('[input]')).slice(-40);
  // Which repair brings the page back: focusing it, telling Chromium it is
  // shown again, or hiding and showing the window. Frames and focus after each.
  const repairs = {};
  for (const [step, code] of [
    ['focusPage', 'w.webContents.focus()'],
    ['showInactive', 'w.showInactive()'],
    ['hideShow', 'w.hide(); w.show()'],
  ]) {
    const did = await settle(
      app.evaluate(({ BrowserWindow }, [find, js]) => {
        const w = new Function('BrowserWindow', `return ${find}`)(BrowserWindow);
        if (!w) return 'no overlay window';
        new Function('w', js)(w);
        return 'done';
      }, [OVERLAY_WINDOW, code]),
      3000,
      step,
    );
    await sleep(300);
    const after = await settle(
      app.evaluate(({ BrowserWindow }, find) => {
        const w = new Function('BrowserWindow', `return ${find}`)(BrowserWindow);
        return w && { visible: w.isVisible(), windowFocused: w.isFocused(), pageFocused: w.webContents.isFocused() };
      }, OVERLAY_WINDOW),
      3000,
      'reading focus',
    );
    repairs[step] = { did, ...after, frames: await countFrames(overlay, 300) };
  }
  const sent = await settle(
    app.evaluate(({ BrowserWindow }, find) => {
      const w = new Function('BrowserWindow', `return ${find}`)(BrowserWindow);
      if (!w) return 'no overlay window';
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      return 'sent';
    }, OVERLAY_WINDOW),
    3000,
    'handing Esc to Chromium',
  );
  const directEscCloses =
    sent === 'sent' ? await until('the overlay to close', () => store(`d.system.getState().overlay === null`), 1500).then(() => true, () => false) : sent;
  return {
    page,
    frames: { overlay: overlayFrames, dock: dockFrames, overlayWhileRedrawing: framesWhileRedrawing, windowMs: 500 },
    repairs,
    windowsFocus: fg,
    electronFocus,
    keysSeen: keys,
    directEscCloses,
    capture: shot ? (shot.jpeg ? 'sent as a screenshot' : shot) : 'no overlay window',
    surfaces,
  };
}

/**
 * Presses a real Esc and waits for the overlay to close. If it stays open,
 * throws with overlayDiag's findings and closes it, so later checks start clean.
 */
async function escCloses(what, label) {
  const before = IS_WIN ? await input.cmd('fg', 5000).catch((e) => ({ error: e.message })) : null;
  await input.chord('esc');
  const closed = await until(`${what} to close`, () => store(`d.system.getState().overlay === null`), 4000).catch((e) => e);
  if (!(closed instanceof Error)) return;
  const diag = await overlayDiag(label);
  await store(`d.system.getState().setOverlay(null)`).catch(() => undefined);
  throw new Error(`${closed.message}; before Esc: ${JSON.stringify(before)}; ${JSON.stringify(diag)}`);
}

/** The BrowserWindow of a YourMac window (frame name win:<id>), seen from the main process. */
const nativeWin = (name) =>
  app.evaluate(({ BrowserWindow }, n) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.mainFrame.name === n);
    return w ? { visible: w.isVisible(), focused: w.isFocused(), minimized: w.isMinimized(), bounds: w.getBounds(), title: w.getTitle() } : null;
  }, name);

const notepad = () => store(`Object.values(d.external.getState().windows).find((w) => /notepad\\.exe$/i.test(w.exe || ''))`);
const fgIsNotepad = async () => {
  const fg = await input.cmd('fg');
  return /notepad/i.test(fg.className) || /notepad/i.test(fg.title) ? fg : null;
};
const sameRect = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** Puts Notepad in front the way the Dock does (through the helper), unless it already is. */
async function bringNotepadForward() {
  if (await fgIsNotepad()) return;
  const w = await notepad();
  if (!w) throw new Error('Notepad is not tracked');
  await store(`d.actions.focusWindow(${Number(w.hwnd)})`);
  await until('Notepad in front', fgIsNotepad, 4000);
}

// ----------------------------------------------------------------- installed apps
// In the Windows app the person's real apps stand in for YourMac's own copies
// (src/system/realApps.ts). These helpers read the app list, Spotlight,
// Launchpad and the windows the helper tracks, all from outside that code.

const lower = (s) => String(s || '').trim().toLowerCase();
const fileOf = (p) => lower(p).split(/[\\/]/).pop();
const sameName = (a, b) => lower(a).replace(/\s+/g, ' ') === lower(b).replace(/\s+/g, ' ');
const byAumid = (apps, id) => apps.find((a) => lower(a.aumid) === lower(id));
const byName = (apps, name) => apps.find((a) => sameName(a.name, name));
const isExplorerApp = (a) => lower(a.aumid) === 'microsoft.windows.explorer' || fileOf(a.exe) === 'explorer.exe';
// Edge's own web apps (PWAs) start msedge.exe too; they are not Edge.
const isEdgeApp = (a) => a.kind !== 'web' && (a.name === 'Microsoft Edge' || lower(a.aumid) === 'msedge' || fileOf(a.exe) === 'msedge.exe');
const SETTINGS_AUMID = 'windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel';

/** Spotlight's expected Top Hit per query; a query runs only when one of its apps is installed. */
const TOP_HITS = [
  ['edge', ['Microsoft Edge']],
  ['chrome', ['Google Chrome']],
  ['notepad', ['Notepad']],
  ['cmd', ['Command Prompt']],
  // PowerShell 7 ties with Windows PowerShell for "powershell" (same score and
  // name length) and wins alphabetically; either is a PowerShell, so both pass.
  ['powershell', ['Windows PowerShell'], /^PowerShell 7\b/],
  ['explorer', ['File Explorer']],
  ['finder', ['File Explorer']],
  ['settings', ['Settings']],
  ['task manager', ['Task Manager']],
  ['notpad', ['Notepad']],
];

/**
 * YourMac's copies that a real Windows app replaces, with the names of the
 * apps that do (the same lists as src/system/realApps.ts), or null when one
 * always does: File Explorer ships with Windows, and the default browser (or,
 * without one, the web) stands in for Browser.
 */
const REPLACED = [
  ['Finder', null],
  ['Browser', null],
  ['Text Editor', ['Notepad']],
  ['Notes', ['Sticky Notes', 'Microsoft Sticky Notes', 'OneNote', 'OneNote for Windows 10', 'Microsoft OneNote', 'Notepad']],
  ['Terminal', ['Terminal', 'Windows Terminal', 'Terminal Preview', 'Windows PowerShell']],
  ['Calculator', ['Calculator']],
  ['Camera', ['Camera']],
  ['Music', ['Media Player', 'Spotify']],
  ['Preview', ['Photos', 'Microsoft Photos']],
  ['Activity Monitor', ['Task Manager']],
  ['Calendar', ['Outlook (new)', 'Calendar']],
  ['Reminders', ['Microsoft To Do', 'To Do']],
  ['Clock', ['Clock', 'Alarms & Clock']],
];
/** The built-in names that must not be listed with this app list, each with the real app that replaces it. */
const replacedNow = (apps) =>
  REPLACED.map(([name, real]) => [name, real === null ? 'always' : real.find((r) => byName(apps, r))]).filter(([, by]) => by);

/** Apps to open by app id, best first: Store apps (Notepad on Windows 11, Settings everywhere), then programs Windows Server also has. */
const LAUNCH_PACKAGED = ['Microsoft.WindowsNotepad_8wekyb3d8bbwe!App', SETTINGS_AUMID, 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', 'Microsoft.Paint_8wekyb3d8bbwe!App'];
const LAUNCH_DESKTOP = ['Character Map', 'Remote Desktop Connection'];

/** mulberry32: the "random" apps are the same on every run with the same app list. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function sample(list, n, seed) {
  const rnd = seeded(seed);
  const pool = [...list];
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out;
}

/** The helper's own Apps folder listing, timed: what apps.list() waits for when nothing is cached. */
function helperAppsList() {
  const exe = path.join(ROOT, 'build', 'native', 'yourmac-helper.exe');
  if (!fs.existsSync(exe)) return Promise.resolve({ error: 'the helper is not built' });
  const t0 = Date.now();
  return new Promise((resolve) => {
    execFile(exe, ['--apps-list'], { timeout: 30000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      const wallMs = Date.now() - t0;
      try {
        const o = JSON.parse(String(stdout).trim().split(/\r?\n/).pop());
        resolve({ count: Array.isArray(o.apps) ? o.apps.length : null, ms: o.ms, wallMs, error: o.error });
      } catch {
        resolve({ error: err ? err.message : 'no JSON reply', wallMs });
      }
    });
  });
}

/**
 * Whether a tracked window belongs to an installed app: by app id, program
 * path, the program a "<known folder>\<program>.exe" id names, the Store
 * package folder it runs from, or, for a Store app drawn inside
 * ApplicationFrameHost, the frame's title.
 */
function windowOf(w, a) {
  const exe = lower(w.exe);
  if (a.aumid && lower(w.aumid) === lower(a.aumid)) return true;
  if (!exe && w.className !== 'ApplicationFrameWindow') return false;
  if (a.exe && exe === lower(a.exe)) return true;
  const prog = /([^\\/]+\.exe)$/i.exec(a.aumid || a.exe || '');
  if (prog && fileOf(exe) === lower(prog[1])) return true;
  const fam = /^([^_!\\]+)_[a-z0-9]{13}!/i.exec(a.aumid || '');
  if (fam && exe.includes(`\\windowsapps\\${lower(fam[1])}_`)) return true;
  return w.className === 'ApplicationFrameWindow' && sameName(w.title, a.name);
}

const trackedWindows = () => H(() => Object.values(window.__yourmacDebug.external.getState().windows));
const closeTracked = (hwnd) => H((h) => window.yourmac.desktop.helper('window.close', { hwnd: h }), hwnd).catch((e) => e.message);
const brief = (w) => ({ hwnd: w.hwnd, title: w.title, exe: w.exe, className: w.className, aumid: w.aumid });
const dockSel = (key) => `.dock-item[data-key="${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
const SPOTLIGHT_FIELD = '[data-testid="spotlight"] input';
/**
 * YourMac's own artwork: AppIcon marks its svg with data-look. A Windows app's
 * icon (NativeAppIcon) has data-look too since the Looks apply to it, but it
 * alone says how it was fitted (data-fit), which tells the two apart.
 */
const BUILT_IN_ICON = 'svg[data-look]:not([data-fit])';

/** Opens Spotlight with a real Alt+Space, as the Notepad check does, and returns the overlay page. */
async function openSpotlight() {
  await store(`d.system.getState().setOverlay(null)`);
  await input.chord('alt', 'space');
  await until('Spotlight', () => store(`d.system.getState().overlay === 'spotlight'`), 4000);
  const overlay = await surface('overlay');
  await until('the Spotlight field', () => overlay.evaluate((sel) => !!document.querySelector(sel), SPOTLIGHT_FIELD), 4000);
  return overlay;
}

/** Runs fn with Spotlight open, then empties the field (Esc would only clear it) and closes it with a real Esc. */
async function withSpotlight(label, fn) {
  const overlay = await openSpotlight();
  let out;
  let err = null;
  try {
    out = await fn(overlay);
  } catch (e) {
    err = e;
  }
  const closeErr = await overlay
    .fill(SPOTLIGHT_FIELD, '', { timeout: 3000 })
    .then(() => escCloses('Spotlight', label))
    .then(
      () => null,
      (e) => e,
    );
  if (err && closeErr) throw new Error(`${err.message}\n(closing Spotlight also failed: ${closeErr.message.slice(0, 2000)})`);
  if (err || closeErr) throw err || closeErr;
  return out;
}

/**
 * Types a query into Spotlight and reads its rows: group, title, and whether
 * the icon is YourMac's own artwork (BUILT_IN_ICON), which tells a built-in
 * copy from a real app of the same name.
 */
async function spotlightRows(overlay, q) {
  await overlay.fill(SPOTLIGHT_FIELD, q, { timeout: 3000 });
  return until(`Spotlight results for "${q}"`, () =>
    overlay.evaluate(([sel, query, builtInIcon]) => {
      const field = document.querySelector(sel);
      if (!field || field.value !== query) return null;
      const rows = [];
      let group = '';
      for (const block of document.querySelectorAll('[data-testid="spotlight"] .sp-list > div')) {
        const header = block.querySelector('.sp-group');
        if (header) group = header.textContent.trim();
        const row = block.querySelector('.sp-row');
        if (!row) continue;
        rows.push({ group, title: (row.querySelector('.sp-title')?.textContent || '').trim(), builtIn: !!row.querySelector(`.sp-icon ${builtInIcon}`) });
      }
      // The web search row is always there once the query is.
      return rows.length ? rows : null;
    }, [SPOTLIGHT_FIELD, q, BUILT_IN_ICON]), 3000, 60);
}
const topHit = (rows) => (rows[0] && rows[0].group === 'Top Hit' ? rows[0] : null);
const appRow = (r) => r.group === 'Top Hit' || r.group === 'Applications';

/**
 * Opens an installed app from Spotlight: its name as the query, then a real
 * Enter on the Top Hit, which must be the real app (a built-in copy of the same
 * name would open it through YourMac's redirect, not by its app id). If the real
 * Enter does not reach Spotlight, Enter goes to the page instead: key routing
 * has its own checks. Returns how Enter got there and when it was pressed.
 */
async function openFromSpotlight(winApp) {
  const overlay = await openSpotlight();
  let via = 'a real Enter';
  let pressedAt;
  try {
    const rows = await spotlightRows(overlay, winApp.name);
    const top = topHit(rows);
    if (!top || top.builtIn || !sameName(top.title, winApp.name)) throw new Error(`the Top Hit for "${winApp.name}" is ${JSON.stringify(top)}; rows: ${JSON.stringify(rows.slice(0, 4))}`);
    pressedAt = Date.now();
    await input.chord('enter');
    const closed = await until('Spotlight to open the Top Hit', () => store(`d.system.getState().overlay === null`), 3000).then(() => true, () => false);
    if (!closed) {
      via = `Enter sent to the page (the real one did not reach Spotlight; keys: ${JSON.stringify(keysSeen(4))})`;
      pressedAt = Date.now();
      await overlay.press(SPOTLIGHT_FIELD, 'Enter', { timeout: 3000 });
      await until('Spotlight to open the Top Hit', () => store(`d.system.getState().overlay === null`), 3000);
    }
  } catch (err) {
    await store(`d.system.getState().setOverlay(null)`).catch(() => undefined);
    throw err;
  }
  return { via, pressedAt };
}

// ----------------------------------------------------------------- the Genie (Phase 2)
// The helper plays the Genie for real windows and reports each one as a
// "genie.done" (or "genie.failed") event, which the host page records in
// window.__yourmacDebug.genieLog (newest last, at most 20). Windows' own
// minimize animation is read by the input driver, independently of YourMac.

/** The Genie's length in YourMac (src/shell/native/genie.ts genieDuration, the helper's default too). */
const GENIE_MS = 560;

/** Windows' own minimize animation before YourMac started: { original, baseline } or { error }. */
let anim = null;

/**
 * Reads SPI_GETANIMATION iMinAnimate before YourMac starts. If it is off, it is
 * turned on for this session (never saved; put back at the end), so that
 * "YourMac turns it off and puts it back" can be seen at all.
 */
async function readAnimBaseline() {
  const a = await input.cmd('anim').catch((e) => ({ error: e.message }));
  if (a.error) return { error: a.error };
  if (typeof a.minAnimate !== 'number') return { error: `the driver answered ${JSON.stringify(a)}` };
  if (a.minAnimate !== 0) return { original: a.minAnimate, baseline: a.minAnimate };
  const on = await input.cmd('anim-set 1').catch((e) => ({ error: e.message }));
  return on.error ? { original: 0, baseline: 0, note: `could not turn it on for the test: ${on.error}` } : { original: 0, baseline: on.minAnimate, note: 'was off: on for this session' };
}

const animError = () => (anim && !anim.error ? null : `cannot read Windows’ minimize animation (SPI_GETANIMATION) through the input driver: ${anim ? anim.error : 'no reading before YourMac started'}`);

/** Throws unless Windows' own minimize animation is back to what it was before YourMac started. */
async function animRestored(when) {
  const err = animError();
  if (err) throw new Error(err);
  let last = null;
  const ok = await until(`Windows’ minimize animation back ${when}`, async () => {
    last = await input.cmd('anim');
    return last.minAnimate === anim.baseline;
  }, 5000, 100).then(() => true, () => false);
  if (!ok) throw new Error(`Windows’ own minimize animation was not put back ${when}: iMinAnimate is ${last ? last.minAnimate : 'unknown'}, it was ${anim.baseline} before YourMac started`);
  return { minAnimate: last.minAnimate, baseline: anim.baseline };
}

/** What the helper knows of a window now ({hwnd, minimized, rect (physical), bounds (DIPs), ...}), or null. */
const winInfo = (hwnd) => H((h) => window.yourmac.desktop.helper('window.info', { hwnd: h }), hwnd);

/** Polls the helper until the window is minimized; returns when it saw that, or null. */
async function minimizedAt(hwnd, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const w = await winInfo(hwnd).catch(() => null);
    if (w && w.minimized) return Date.now();
  }
  return null;
}

/** Notes where the host's genieLog ends now; genieSince() returns what comes after. */
async function genieMark() {
  const n = await H(() => {
    const log = window.__yourmacDebug && window.__yourmacDebug.genieLog;
    if (!Array.isArray(log)) return null;
    window.__e2eGenieMark = log[log.length - 1] || null;
    return log.length;
  });
  if (n === null) throw new Error('window.__yourmacDebug.genieLog is missing in the host page: the renderer must record every helper "genie.done" / "genie.failed" there');
  return n;
}

/**
 * The genieLog entries recorded since genieMark(), pictures shortened. Entries
 * leave the log from the front only, so if the mark has gone, all are newer.
 */
const genieSince = () =>
  H(() => {
    const log = window.__yourmacDebug.genieLog || [];
    const i = window.__e2eGenieMark ? log.indexOf(window.__e2eGenieMark) : -1;
    return log.slice(i + 1).map((e) => ({
      ...e,
      snapshot: typeof e.snapshot === 'string' ? `${e.snapshot.slice(0, 22)}… (${e.snapshot.length} chars)` : e.snapshot,
      snapshotIsPng: typeof e.snapshot === 'string' ? e.snapshot.startsWith('data:image/png;base64,') : undefined,
    }));
  });

/** What YourMac's main process and pages said about the Genie lately. */
const genieLines = () => logTail.filter((l) => /genie/i.test(l)).slice(-12);

/**
 * Waits for the Genie's result for a window: the first genie.done of that kind
 * since genieMark(). A genie.failed for it fails at once with the helper's reason.
 */
async function genieDone(hwnd, kind, timeout = 5000) {
  let seen = [];
  const hit = await until(`the host's genieLog to get a genie.done (${kind}) for window ${hwnd}`, async () => {
    seen = await genieSince();
    return seen.find((e) => Number(e.hwnd) === Number(hwnd) && e.kind === kind && (e.type === 'done' || e.type === 'failed')) || null;
  }, timeout, 50).catch((err) => new Error(`${err.message}\ngenieLog since the action: ${JSON.stringify(seen)}\nGenie log lines: ${JSON.stringify(genieLines())}`));
  if (hit instanceof Error) throw hit;
  if (hit.type === 'failed') throw new Error(`the helper could not animate the ${kind} (genie.failed): ${hit.error}\nentry: ${JSON.stringify(hit)}\nGenie log lines: ${JSON.stringify(genieLines())}`);
  return hit;
}

/** What is wrong with a genie.done entry, against what the checks expect of every Genie. */
function genieProblems(e, source) {
  const out = [];
  if (e.source !== source) out.push(`source is ${JSON.stringify(e.source)}, not "${source}"`);
  if (e.effect !== 'genie') out.push(`effect is ${JSON.stringify(e.effect)}, not "genie"`);
  if (!(e.frames >= 10)) out.push(`only ${e.frames} frames (at least 10)`);
  if (!(e.ms >= 250 && e.ms <= 2500)) out.push(`it took ${e.ms} ms (250 to 2500)`);
  return out;
}

/** The element's rect in physical screen pixels, {x, y, w, h} like the helper's. */
async function screenRect(page, selector) {
  const r = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(window.screenX + b.left), y: Math.round(window.screenY + b.top), width: Math.round(b.width), height: Math.round(b.height) };
  }, selector);
  if (!r) throw new Error(`nothing matches ${selector}`);
  const p = await app.evaluate(({ screen }, d) => (process.platform === 'win32' ? screen.dipToScreenRect(null, d) : d), r);
  return { x: p.x, y: p.y, w: p.width, h: p.height };
}

/** The primary display in physical pixels. */
const primaryPhys = () =>
  app.evaluate(({ screen }) => {
    const d = screen.getPrimaryDisplay();
    const b = process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
    return { x: b.x, y: b.y, w: b.width, h: b.height, scale: d.scaleFactor };
  });

const sameBox = (a, b, tol = 2) => !!a && !!b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= tol);

/** The Dock's tiles of minimized Windows windows, with the picture each shows. */
const extwinTiles = (dock) =>
  dock.evaluate(() =>
    [...document.querySelectorAll('.dock-item[data-kind="extwin"]')].map((el) => {
      const img = el.querySelector('img');
      return {
        key: el.getAttribute('data-key'),
        label: (el.querySelector('.dock-label')?.textContent || '').trim(),
        img: img ? { src: (img.getAttribute('src') || '').slice(0, 30), complete: img.complete, width: img.naturalWidth, height: img.naturalHeight } : null,
      };
    }),
  );

/** The minimized-window tile of hwnd: the one whose key names it, else the only one there is; with a selector for osClick. */
async function extwinTileOf(dock, hwnd) {
  const all = await extwinTiles(dock);
  const t = all.find((x) => String(x.key || '').split(/\D+/).includes(String(hwnd))) || (all.length === 1 ? all[0] : null);
  return t ? { ...t, selector: t.key ? dockSel(t.key) : '.dock-item[data-kind="extwin"]', all } : null;
}

/**
 * In the Dock page: notes, with the time, every change in which tiles bounce
 * (.dock-icon.bounce). A fast app can start and stop bouncing between two polls.
 */
function installBounceWatch() {
  if (window.__e2eBounce) window.__e2eBounce.obs.disconnect();
  const bouncing = () => [...document.querySelectorAll('.dock-item')].filter((el) => el.querySelector('.dock-icon.bounce')).map((el) => el.getAttribute('data-key') || '?');
  const log = [{ at: Date.now(), keys: bouncing() }];
  let last = JSON.stringify(log[0].keys);
  const obs = new MutationObserver(() => {
    const keys = bouncing();
    const sig = JSON.stringify(keys);
    if (sig !== last) {
      last = sig;
      log.push({ at: Date.now(), keys });
    }
  });
  obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  window.__e2eBounce = { obs, log };
}

/** In the host page: notes, with the time, every window YourMac starts tracking from now on. */
function installWindowWatch() {
  if (window.__e2eWindowWatch) window.__e2eWindowWatch();
  const ext = window.__yourmacDebug.external;
  const seen = new Set(Object.keys(ext.getState().windows));
  const found = [];
  window.__e2eNewWindows = found;
  window.__e2eWindowWatch = ext.subscribe((s) => {
    for (const [k, w] of Object.entries(s.windows)) {
      if (seen.has(k)) continue;
      seen.add(k);
      found.push({ at: Date.now(), hwnd: w.hwnd, exe: w.exe, aumid: w.aumid, className: w.className, title: w.title });
    }
  });
}

// ----------------------------------------------------------------- checks

async function main() {
  const devServer = await ensureDevServer();
  // The CI runner keeps a log console on its desktop; it is not part of the test.
  if (IS_WIN) emit({ info: 'consoles', ...(await input.cmd('minimize-consoles')) });
  emit({ info: 'environment', platform: process.platform, node: process.version, devUrl: DEV_URL, devServer });
  const baseline = IS_WIN ? await input.cmd('shell') : null;
  if (baseline) emit({ info: 'baseline', ...baseline });
  if (IS_WIN) {
    anim = await readAnimBaseline();
    emit({ info: 'minimize animation (SPI_GETANIMATION iMinAnimate)', ...anim });
  }

  const up = await check('shell mode starts with the helper', async () => {
    await launch();
    if (IS_WIN && !info.helper) throw new Error(`the helper is not running: ${JSON.stringify(info)}`);
    return { helper: info.helper, displays: info.displays.map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scale: d.scaleFactor })) };
  });
  if (!up) return;

  await check('menu bar, Dock, desktop and overlay windows on every display', async () => {
    const want = info.displays.flatMap((d) => ['desktop', 'menubar', 'dock', 'overlay'].map((k) => `surface:${k}:${d.id}`));
    const have = await until('every surface window', async () => {
      const names = (await pages()).map((p) => p.name);
      return want.every((w) => names.includes(w)) && names;
    }, 20000);
    const d = info.displays.find((x) => String(x.id) === primaryId());
    const db = d.bounds;
    // Give the AppBars time to change the work area (which moves windows) and YourMac time to put them back.
    await sleep(2500);
    const states = await surfaceStates();
    const of = (kind) => states.find((x) => x.frame === `surface:${kind}:${primaryId()}`);
    const problems = [];
    // Exact on Windows. Linux window managers may keep a full-screen window a pixel smaller.
    const tol = IS_WIN ? 0 : 2;
    const same = (a, b) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) <= tol);
    for (const kind of ['desktop', 'overlay']) {
      const st = of(kind);
      if (!st || !same(st.bounds, db)) problems.push(`${kind} at ${JSON.stringify(st && st.bounds)}, not the whole display`);
    }
    const mb = of('menubar');
    // Windows keeps normal windows at least about 39 px tall; the bar itself must be 24 px at the top.
    if (!mb || mb.bounds.x !== db.x || mb.bounds.y !== db.y || mb.bounds.width !== db.width || mb.bounds.height < info.menubarHeight || mb.bounds.height > 48)
      problems.push(`menu bar window at ${JSON.stringify(mb && mb.bounds)}`);
    const bar = await (await surface('menubar')).evaluate(() => {
      const r = document.querySelector('.menubar')?.getBoundingClientRect();
      return r ? { top: r.top, height: r.height } : null;
    });
    if (!bar || bar.top !== 0 || bar.height !== info.menubarHeight) problems.push(`menu bar element ${JSON.stringify(bar)}`);
    const dock = of('dock');
    if (!dock || dock.bounds.y + dock.bounds.height !== db.y + db.height || dock.bounds.width !== db.width) problems.push(`Dock window at ${JSON.stringify(dock && dock.bounds)}, not on the bottom edge`);
    if (IS_WIN) {
      for (const kind of ['menubar', 'dock']) {
        const st = of(kind);
        if (st && st.osTopmost === false) problems.push(`${kind} is not always on top in Windows (Electron says ${st.onTop})`);
      }
      const desk = of('desktop');
      if (dock && desk && dock.zIndex > desk.zIndex) problems.push('the Dock is behind the desktop window');
    }
    if (problems.length) throw new Error(`${problems.join('; ')}\nsurfaces: ${JSON.stringify(states)}\nlog: ${JSON.stringify(logTail.filter((l) => !l.startsWith("[vite]")).slice(-10))}`);
    return { surfaces: have.filter((n) => n.startsWith('surface:')).length, menubarWindow: mb.bounds, bar, dock: dock.bounds };
  });

  await check('the menu bar and Dock reserve screen space (AppBars)', async () => {
    const r = await until('a work area without the menu bar and Dock', async () => {
      const d = await app.evaluate(({ screen }) => {
        const p = screen.getPrimaryDisplay();
        return { bounds: p.bounds, workArea: p.workArea };
      });
      const top = d.workArea.y - d.bounds.y;
      const bottom = d.bounds.y + d.bounds.height - (d.workArea.y + d.workArea.height);
      return top >= info.menubarHeight && bottom >= 30 ? { ...d, top, bottom } : null;
    }, 12000);
    return { ...r, windows: await input.cmd('shell') };
  }, { windowsOnly: true });

  await check('the Windows taskbar is hidden while YourMac is the desktop', async () => {
    const s = await until('the taskbar to hide', async () => {
      const st = await input.cmd('shell');
      return !st.taskbarVisible && st.autoHide ? st : null;
    }, 8000);
    return { windows: s, helper: await H(() => window.yourmac.desktop.helper('taskbar.status')) };
  }, { windowsOnly: true });

  await sleep(1500);
  await screenshot('01-desktop');

  // ---- a YourMac app is a real window
  // On Windows File Explorer stands in for Finder, so the YourMac window there
  // is YourMac Settings, opened the way the menu bar's logo menu does.
  // (finderName keeps its name: it is "the YourMac window" in the checks below.)
  let finderName = null;
  const ownApp = IS_WIN ? 'settings' : 'finder';
  await check(IS_WIN ? 'YourMac Settings opens as its own native window' : 'Finder opens from the Dock as its own native window', async () => {
    if (IS_WIN) await H(() => window.__yourmacDebug.system.getState().launch('settings'));
    else await (await surface('dock')).click('.dock-item[data-key="app:finder"]');
    const p = await until(`a ${ownApp} window`, async () => {
      for (const x of await pages()) {
        if (x.name.startsWith('win:') && (await x.page.evaluate((id) => !!document.querySelector(`[data-testid="${id}"]`), ownApp).catch(() => false))) return x;
      }
      return null;
    }, 10000);
    finderName = p.name;
    const w = await until('the Finder window to be shown and focused', async () => {
      const n = await nativeWin(p.name);
      return n && n.visible && n.focused ? n : null;
    }, 6000);
    const fg = IS_WIN ? await input.cmd('fg') : null;
    if (fg && fg.title !== w.title) throw new Error(`Windows says ${JSON.stringify(fg)} is in front, not ${w.title}`);
    return { window: p.name, native: w, foreground: fg };
  });

  await check('minimize and restore go through Windows', async () => {
    if (!finderName) skip('no Finder window');
    const id = finderName.slice(4);
    await H((i) => window.__yourmacDebug.system.getState().minimize(i), id);
    await until('Windows to minimize it', async () => (await nativeWin(finderName))?.minimized, 5000);
    await H((i) => window.__yourmacDebug.system.getState().restore(i), id);
    const w = await until('Windows to restore and focus it', async () => {
      const n = await nativeWin(finderName);
      return n && !n.minimized && n.visible && n.focused ? n : null;
    }, 5000);
    return w;
  });

  // ---- a Windows program is first-class
  let np = null;
  await check('a Windows program (Notepad) is tracked', async () => {
    spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
    np = await until('Notepad in YourMac’s window list', notepad, 15000);
    return { hwnd: np.hwnd, exe: np.exe, title: np.title, className: np.className, bounds: np.bounds };
  }, { windowsOnly: true });

  let npKey = null;
  await check('Notepad has a Dock icon with a running dot', async () => {
    if (!np) skip('Notepad was not tracked');
    const dock = await surface('dock');
    const item = await until('a Notepad Dock item', () =>
      dock.evaluate(() => {
        const el = [...document.querySelectorAll('.dock-item')].find((x) => /notepad/i.test(x.getAttribute('data-key') || ''));
        return el ? { key: el.getAttribute('data-key'), dot: !!el.querySelector('.dock-dot'), label: el.querySelector('.dock-label')?.textContent } : null;
      }), 8000);
    if (!item.dot) throw new Error(`no running dot: ${JSON.stringify(item)}`);
    npKey = item.key;
    return item;
  }, { windowsOnly: true });

  const npSel = () => `.dock-item[data-key="${npKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;

  await check('clicking Notepad in the Dock brings it to the front and the menu bar follows', async () => {
    if (!npKey) skip('no Notepad Dock item');
    const dock = await surface('dock');
    // Three rounds, each from a YourMac window in front, to catch a click that
    // only sometimes goes wrong.
    let fg = null;
    for (let round = 1; round <= (finderName ? 3 : 1); round++) {
      if (finderName) {
        await H((i) => window.__yourmacDebug.system.getState().focus(i), finderName.slice(4));
        await until(`round ${round}: Finder in front before the click`, async () => (await nativeWin(finderName))?.focused && !(await fgIsNotepad()), 4000);
        await sleep(300);
      }
      await osClick(dock, npSel());
      fg = await until(`round ${round}: Windows to put Notepad in front`, fgIsNotepad, 5000);
    }
    const menubar = await surface('menubar');
    const name = await until('the menu bar to show Notepad', async () => {
      const t = await menubar.evaluate(() => document.querySelector('.menubar-title.app-name')?.textContent?.trim());
      return /notepad/i.test(t || '') ? t : null;
    }, 4000);
    await screenshot('02-notepad-front');
    return { foreground: fg, menubar: name };
  }, { windowsOnly: true });

  await check('clicking the app in front minimizes it, and clicking again restores it', async () => {
    if (!npKey) skip('no Notepad Dock item');
    const dock = await surface('dock');
    await osClick(dock, npSel());
    await until('Notepad to minimize', async () => (await notepad())?.minimized, 5000);
    await osClick(dock, npSel());
    await until('Notepad to come back', async () => {
      const w = await notepad();
      return w && !w.minimized;
    }, 5000);
    return { foreground: await until('Notepad in front', fgIsNotepad, 4000) };
  }, { windowsOnly: true });

  // ---- global shortcuts while a Windows program is in front
  await check('Alt+Space opens Spotlight while Notepad is in front, Esc hands focus back', async () => {
    if (!np) skip('Notepad was not tracked');
    await bringNotepadForward();
    const before = await screenCells();
    await input.chord('alt', 'space');
    await until('Spotlight', () => store(`d.system.getState().overlay === 'spotlight'`), 4000);
    await sleep(400);
    const drawn = changedShare(before, await screenCells());
    await screenshot('03-spotlight-over-notepad');
    const over = await input.cmd('fg');
    await escCloses('Spotlight', '03');
    mustHaveDrawn('Spotlight', drawn);
    const back = await until('Notepad back in front', fgIsNotepad, 4000);
    return { whileOpen: over, after: back, screenChanged: drawn };
  }, { windowsOnly: true });

  await check('Alt+Tab switches between Notepad and a YourMac window', async () => {
    if (!np || !finderName) skip('needs Notepad and Finder');
    await bringNotepadForward();
    await input.cmd(`down ${VK.alt}`);
    await input.chord('tab');
    let sw;
    try {
      sw = await until('the app switcher', () => store(`(() => { const s = d.switcher.getState(); return s.open && { index: s.index, items: s.items.map((i) => i.kind === 'internal' ? i.appId : i.app.name) }; })()`), 4000);
      await sleep(300);
      await screenshot('04-switcher');
    } finally {
      await input.cmd(`up ${VK.alt}`);
    }
    const finder = await until('the Finder window in front', async () => {
      const n = await nativeWin(finderName);
      const fg = await input.cmd('fg');
      return n && n.focused && fg.title === n.title ? fg : null;
    }, 4000);
    await input.cmd(`down ${VK.alt}`);
    await input.chord('tab');
    await input.cmd(`up ${VK.alt}`);
    const back = await until('Notepad back in front', fgIsNotepad, 4000);
    return { switcher: sw, first: finder.title, second: back.title };
  }, { windowsOnly: true });

  await check('Win+Tab opens Mission Control with live previews of both kinds of window', async () => {
    if (!np || !finderName) skip('needs Notepad and Finder');
    const before = await screenCells();
    await input.chord('win', 'tab');
    await until('Mission Control', () => store(`d.system.getState().overlay === 'mission'`), 4000);
    const overlay = await surface('overlay');
    const cards = await until('previews', () =>
      overlay.evaluate(() => {
        const all = [...document.querySelectorAll('.shell-mc-card')];
        const shots = all.filter((c) => {
          const img = c.querySelector('img');
          return img && img.complete && img.naturalWidth > 0;
        });
        return shots.length >= 2 && { cards: all.length, withPreview: shots.length };
      }), 8000);
    const drawn = changedShare(before, await screenCells());
    await screenshot('05-mission-control');
    await escCloses('Mission Control', '05');
    mustHaveDrawn('Mission Control', drawn);
    return { ...cards, screenChanged: drawn };
  }, { windowsOnly: true });

  await check('tapping the Windows key opens Launchpad, not the Start menu', async () => {
    const before = await screenCells();
    // Watch the foreground the whole time: the Start menu could flash open and shut.
    await input.cmd('watch-start');
    await input.chord('win');
    let seen;
    try {
      await until('Launchpad', () => store(`d.system.getState().overlay === 'launchpad'`), 4000);
      await sleep(500);
    } finally {
      seen = (await input.cmd('watch-stop')).classes || [];
    }
    const drawn = changedShare(before, await screenCells());
    const fg = await input.cmd('fg');
    await screenshot('06-launchpad');
    await escCloses('Launchpad', '06');
    const start = seen.filter((c) => /StartMenuExperienceHost|Windows\.UI\.Core\.CoreWindow|SearchHost/i.test(c));
    if (start.length) throw new Error(`the Start menu showed (${start.join(', ')}); foreground classes seen: ${seen.join(', ')}`);
    mustHaveDrawn('Launchpad', drawn);
    return { foreground: fg, foregroundClassesSeen: seen, screenChanged: drawn };
  }, { windowsOnly: true });

  await check('Win+D shows the desktop and brings windows back', async () => {
    if (!np) skip('Notepad was not tracked');
    await input.chord('win', 'd');
    await until('Show Desktop', () => store(`d.system.getState().overlay === 'desktop'`), 4000);
    await until('Notepad to minimize', async () => (await notepad())?.minimized, 5000);
    await input.chord('win', 'd');
    await until('Show Desktop to end', () => store(`d.system.getState().overlay === null`), 4000);
    await until('Notepad to come back', async () => {
      const w = await notepad();
      return w && !w.minimized;
    }, 5000);
    return 'minimized and restored';
  }, { windowsOnly: true });

  // ---- the real Windows apps stand in for YourMac's own copies
  // After the checks above, so the windows these open and close cannot change
  // what those checks expect; before the idle check, which waits 15 s first.
  let apps = [];
  await check('the app list has the real Windows apps, Store apps included', async () => {
    const t0 = Date.now();
    const list = await withTimeout(H(() => window.yourmac.apps.list()), 30000, 'apps.list()');
    const listMs = Date.now() - t0;
    if (!Array.isArray(list)) throw new Error(`apps.list() returned ${JSON.stringify(list).slice(0, 300)}`);
    apps = list;
    const kinds = {};
    for (const a of list) kinds[a.kind || 'none'] = (kinds[a.kind || 'none'] || 0) + 1;
    const explorer = list.find(isExplorerApp);
    const edge = list.find(isEdgeApp);
    const detail = {
      count: list.length,
      kinds,
      helper: await helperAppsList(),
      listCallMs: listMs,
      inStore: await store(`d.system.getState().externalApps.length`),
      defaultBrowser: await H(() => window.yourmac.system.defaultBrowser()).catch((e) => `failed: ${e.message}`),
      explorer: explorer || null,
      edge: edge || null,
      first80: list.slice(0, 80).map((a) => a.name),
    };
    const problems = [];
    if (list.length < 20) problems.push(`only ${list.length} apps`);
    if (!kinds.packaged) problems.push('no packaged (Store) app');
    if (!explorer) problems.push('no File Explorer (aumid Microsoft.Windows.Explorer or explorer.exe)');
    if (!edge) problems.push('no Microsoft Edge');
    if (problems.length) throw new Error(`${problems.join('; ')}\n${JSON.stringify(detail)}`);
    return detail;
  }, { windowsOnly: true });

  await check('app icons load sharp (at least 128 px)', async () => {
    if (!apps.length) skip('no app list');
    const picks = [];
    const missing = [];
    const add = (why, a) => {
      if (!a) missing.push(why);
      else if (!picks.some((p) => p.target === a.target)) picks.push({ why, name: a.name, target: a.target, url: a.icon || '' });
    };
    add('Edge', apps.find(isEdgeApp));
    add('File Explorer', apps.find(isExplorerApp));
    add('Notepad', byName(apps, 'Notepad'));
    add('Settings', byAumid(apps, SETTINGS_AUMID));
    add('a Store app', apps.find((a) => a.kind === 'packaged' && !picks.some((p) => p.target === a.target)));
    if (!picks.length) throw new Error(`none of the apps to check is installed: ${missing.join(', ')}`);
    const icons = await H(
      (list) =>
        Promise.all(
          list.map(
            (p) =>
              new Promise((resolve) => {
                const t0 = performance.now();
                const img = new Image();
                let timer = 0;
                const done = (extra) => {
                  clearTimeout(timer);
                  resolve({ why: p.why, name: p.name, width: img.naturalWidth, height: img.naturalHeight, ms: Math.round(performance.now() - t0), url: p.url.slice(0, 60), ...extra });
                };
                if (!p.url) return done({ error: 'no icon URL' });
                timer = setTimeout(() => done({ error: 'no answer within 15 s' }), 15000);
                img.onerror = () => done({ error: 'failed to load' });
                img.onload = async () => {
                  // A blank square would also be 256 px wide: count the pixels that are drawn.
                  // The icon scheme answers with CORS headers, so it can be read back; if not, that is only noted.
                  let drawn;
                  try {
                    const bmp = await createImageBitmap(await (await fetch(p.url)).blob());
                    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
                    ctx.drawImage(bmp, 0, 0);
                    const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
                    drawn = 0;
                    for (let i = 3; i < px.length; i += 4) if (px[i] > 16) drawn++;
                  } catch (e) {
                    drawn = `not readable: ${e.message}`;
                  }
                  done({ drawnPixels: drawn });
                };
                img.src = p.url;
              }),
          ),
        ),
      picks,
    );
    const bad = icons.filter((i) => i.error || i.width < 128 || i.height < 128 || i.drawnPixels === 0);
    if (bad.length) throw new Error(`${bad.length} of ${icons.length} icons are missing, small or blank: ${JSON.stringify(bad)}\nall: ${JSON.stringify(icons)}\nnot installed: ${missing.join(', ') || 'none'}`);
    return { icons: icons.map((i) => `${i.name}: ${i.width}x${i.height}, ${i.ms} ms, drawn ${i.drawnPixels}`), notInstalled: missing };
  }, { windowsOnly: true });

  await check('Spotlight puts the real Windows app first (Top Hit)', async () => {
    if (!apps.length) skip('no app list');
    const cases = [];
    const skipped = [];
    for (const [q, want, alsoOk] of TOP_HITS) {
      const present = want.filter((n) => byName(apps, n));
      if (present.length) cases.push({ q, want: present, alsoOk });
      else skipped.push(`"${q}": no ${want.join(' / ')}`);
    }
    // Ten more by exact name, one of each name, picked the same way on every run.
    const seen = new Set();
    const pool = [...apps]
      .filter((a) => /[\p{L}\p{N}]/u.test(a.name) && !seen.has(lower(a.name)) && seen.add(lower(a.name)))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const a of sample(pool, 10, 0x5eed)) cases.push({ q: a.name.trim(), want: [a.name], random: true });
    const results = await withSpotlight('07-top-hits', async (overlay) => {
      const out = [];
      for (const c of cases) {
        const rows = await spotlightRows(overlay, c.q);
        const top = topHit(rows);
        const ok = !!top && (c.want.some((n) => sameName(n, top.title)) || (!!c.alsoOk && c.alsoOk.test(top.title)));
        out.push({ q: c.q, top: top ? top.title : null, ok, ...(ok ? {} : { want: c.want, rows: rows.slice(0, 4) }), ...(c.random ? { random: true } : {}) });
      }
      return out;
    });
    const wrong = results.filter((r) => !r.ok);
    const lines = results.map((r) => `${r.ok ? 'ok' : 'WRONG'} "${r.q}" -> ${r.top}`);
    if (wrong.length) throw new Error(`${wrong.length} of ${results.length} Top Hits are wrong: ${JSON.stringify(wrong)}\nall: ${JSON.stringify(lines)}\nskipped: ${JSON.stringify(skipped)}`);
    return { queries: results.length, results: lines, skipped };
  }, { windowsOnly: true });

  const replaced = replacedNow(apps);
  await check('Spotlight lists no built-in copy of an installed Windows app ("finder" finds File Explorer)', async () => {
    if (!apps.length) skip('no app list');
    const found = await withSpotlight('07-finder', async (overlay) => {
      // YourMac Settings always stays; if it does not read as built in, the
      // icon test (BUILT_IN_ICON) below cannot tell the copies apart either.
      const control = (await spotlightRows(overlay, 'YourMac Settings')).find((r) => appRow(r) && r.title === 'YourMac Settings');
      if (!control || !control.builtIn) throw new Error(`cannot tell built-in rows apart: "YourMac Settings" reads as ${JSON.stringify(control)}`);
      const finderRows = await spotlightRows(overlay, 'finder');
      await screenshot('07-spotlight-finder');
      const out = { finder: finderRows.slice(0, 6), copies: [] };
      for (const [name] of replaced) {
        const rows = name === 'Finder' ? finderRows : await spotlightRows(overlay, name);
        for (const r of rows) if (appRow(r) && r.builtIn && r.title === name) out.copies.push({ query: name, row: r });
      }
      return out;
    });
    const top = topHit(found.finder);
    const problems = [];
    if (found.copies.length) problems.push(`built-in copies listed: ${JSON.stringify(found.copies)}`);
    if (found.finder.some((r) => appRow(r) && r.title === 'Finder')) problems.push('"finder" lists a Finder app');
    if (!top || top.title !== 'File Explorer' || top.builtIn) problems.push(`the Top Hit for "finder" is ${JSON.stringify(top)}, not File Explorer`);
    if (problems.length) throw new Error(`${problems.join('; ')}\n"finder" rows: ${JSON.stringify(found.finder)}\nreplaced: ${JSON.stringify(replaced)}`);
    return { finderTopHit: top.title, checked: replaced.map(([name, by]) => `${name} (by ${by})`) };
  }, { windowsOnly: true });

  await check('Launchpad lists the real apps, not YourMac’s copies of them', async () => {
    if (!apps.length) skip('no app list');
    const want = await store(`d.system.getState().externalApps.length`);
    await store(`d.system.getState().setOverlay('launchpad')`);
    let tiles;
    try {
      const overlay = await surface('overlay');
      tiles = await until(`Launchpad tiles for all ${want} Windows apps`, async () => {
        const t = await overlay.evaluate(
          (builtInIcon) =>
            [...document.querySelectorAll('[data-testid="launchpad"] .lp-tile')].map((el) => ({
              name: (el.querySelector('.lp-name')?.textContent || '').trim(),
              builtIn: !!el.querySelector(`.lp-icon ${builtInIcon}`),
            })),
          BUILT_IN_ICON,
        );
        return t.filter((x) => !x.builtIn).length >= want && t;
      }, 8000);
      await sleep(300);
      await screenshot('08-launchpad-real-apps');
    } finally {
      await store(`d.system.getState().setOverlay(null)`).catch(() => undefined);
      await until('Launchpad to close', () => store(`d.system.getState().overlay === null`), 4000).catch(() => undefined);
    }
    const builtIn = tiles.filter((t) => t.builtIn).map((t) => t.name);
    const problems = [];
    if (!builtIn.includes('YourMac Settings')) problems.push(`cannot tell built-in tiles apart: no built-in "YourMac Settings" among ${JSON.stringify(builtIn)}`);
    const copies = replaced.filter(([name]) => builtIn.includes(name)).map(([name, by]) => `${name} (replaced by ${by})`);
    if (copies.length) problems.push(`built-in copies shown: ${copies.join(', ')}`);
    if (!tiles.some((t) => !t.builtIn && t.name === 'File Explorer')) problems.push('no File Explorer tile');
    if (problems.length) throw new Error(`${problems.join('; ')}\nbuilt-in tiles: ${JSON.stringify(builtIn)}\ntiles: ${tiles.length}`);
    // Built-in copies that stay because nothing installed replaces them (Camera on Windows Server, say).
    return { tiles: tiles.length, windowsApps: tiles.length - builtIn.length, builtIn };
  }, { windowsOnly: true });

  await check('the Dock starts with File Explorer, and clicking it opens File Explorer', async () => {
    await store(`d.system.getState().setOverlay(null)`);
    const dock = await surface('dock');
    const first = await until('the first Dock item', () =>
      dock.evaluate(() => {
        const el = document.querySelector('.dock-item');
        return el && { key: el.getAttribute('data-key'), label: (el.querySelector('.dock-label')?.textContent || '').trim() };
      }), 5000);
    const pinned = await store(`d.settings.getState().dockPinned`);
    if (first.label !== 'File Explorer') throw new Error(`the first Dock item is ${JSON.stringify(first)}; pinned: ${JSON.stringify(pinned)}`);
    const explorerWindows = async () => (await trackedWindows()).filter((w) => w.className === 'CabinetWClass');
    const before = new Set((await explorerWindows()).map((w) => w.hwnd));
    await osClick(dock, dockSel(first.key));
    const t0 = Date.now();
    const got = await until('a File Explorer window', async () => {
      const fresh = (await explorerWindows()).filter((w) => !before.has(w.hwnd));
      if (fresh.length) return { fresh };
      // One was open already: the Dock brings it forward instead.
      const front = await store(`d.external.getState().front`);
      return before.has(front) ? { broughtForward: front } : null;
    }, 15000);
    const ms = Date.now() - t0;
    const closed = [];
    for (const w of got.fresh || []) closed.push(await closeTracked(w.hwnd));
    return { first, pinned, opened: got.fresh ? got.fresh.map(brief) : got, afterMs: ms, closed };
  }, { windowsOnly: true });

  await check('an app that is not running opens from Spotlight by its app id (AUMID)', async () => {
    if (!apps.length) skip('no app list');
    const windows = await trackedWindows();
    const candidates = [...LAUNCH_PACKAGED.map((id) => byAumid(apps, id)), ...LAUNCH_DESKTOP.map((n) => byName(apps, n))].filter(Boolean);
    const app = candidates.find((a) => !windows.some((w) => windowOf(w, a)));
    if (!app) skip(`no candidate is installed and closed: ${JSON.stringify(candidates.map((a) => a.name))}`);
    const before = new Set(windows.map((w) => w.hwnd));
    const { via } = await openFromSpotlight(app);
    const t0 = Date.now();
    let w;
    try {
      w = await until(`a window of ${app.name}`, async () => (await trackedWindows()).find((x) => !before.has(x.hwnd) && windowOf(x, app)), 20000, 250);
    } catch (err) {
      const fresh = (await trackedWindows()).filter((x) => !before.has(x.hwnd)).map(brief);
      throw new Error(`${err.message}\napp: ${JSON.stringify(app)}\nvia: ${via}\nnew windows: ${JSON.stringify(fresh)}`);
    }
    const ms = Date.now() - t0;
    const closed = await closeTracked(w.hwnd);
    return { app: { name: app.name, aumid: app.aumid, kind: app.kind }, window: brief(w), appearedAfterMs: ms, via, closed };
  }, { windowsOnly: true });

  // ---- Phase 2: the Genie and the Dock for Windows apps
  // After the checks above, which these would disturb (they close the YourMac
  // window, minimize Notepad and start an app); before the idle check.
  await check('Windows’ own minimize animation is off only while YourMac runs', async () => {
    const err = animError();
    if (err) throw new Error(err);
    let last = null;
    const off = await until('YourMac to turn Windows’ own minimize animation off', async () => {
      last = await input.cmd('anim');
      return last.minAnimate === 0;
    }, 8000).then(() => true, () => false);
    if (!off) throw new Error(`iMinAnimate is ${last ? last.minAnimate : 'unknown'} while YourMac runs with the Genie on: it must be 0, or Windows animates the minimize as well\nGenie log lines: ${JSON.stringify(genieLines())}`);
    return { beforeYourMac: anim, whileRunning: last.minAnimate, afterwards: 'checked after the emergency exit and after the kill below' };
  }, { windowsOnly: true });

  /** Notepad before the Genie minimized it: { hwnd, rect (physical) }, once it is minimized. */
  let genieNp = null;
  await check('minimizing a Windows app from the Dock plays the Genie', async () => {
    if (!np || !npKey) skip('no Notepad Dock item');
    const hwnd = Number(np.hwnd);
    // The YourMac window may be behind Notepad: close it, so what Notepad
    // uncovers is the wallpaper, which a picture tells apart from Notepad.
    if (finderName) {
      await H((i) => window.__yourmacDebug.system.getState().close(i), finderName.slice(4)).catch(() => undefined);
      await until('the YourMac window to close', async () => !(await nativeWin(finderName))?.visible, 5000).catch(() => undefined);
      finderName = null;
    }
    await bringNotepadForward();
    // The Dock minimizes the app in front; YourMac must know it is Notepad.
    await until('YourMac to see Notepad in front', () => store(`d.external.getState().front === ${hwnd}`), 3000);
    const pre = await winInfo(hwnd);
    if (!pre || pre.minimized || !pre.rect) throw new Error(`the helper reports Notepad as ${JSON.stringify(pre)}`);
    const dock = await surface('dock');
    const scr = await primaryPhys();
    await genieMark();
    let before = null;
    await osClick(dock, npSel(), async () => {
      before = await grab('genie-before');
    });
    const clickedAt = Date.now();
    const startedAt = await minimizedAt(hwnd, 3000);
    // Pictures back to back while it plays; the one nearest 40% becomes the screenshot.
    const frames = [];
    while (startedAt && frames.length < 6 && Date.now() - startedAt < GENIE_MS * 1.6) frames.push(await grab(`genie-${frames.length}`));
    const problems = [];
    if (!startedAt) problems.push('Notepad did not minimize within 3 s of the click on its Dock tile');
    let entry = null;
    try {
      entry = await genieDone(hwnd, 'minimize', 5000);
    } catch (err) {
      problems.push(err.message);
    }
    if (entry) problems.push(...genieProblems(entry, 'yourmac'));
    await sleep(300); // the Dock settles
    const after = await grab('genie-after');
    const end = await winInfo(hwnd).catch(() => null);
    if (!end || !end.minimized) problems.push(`Notepad is not minimized after the Genie (helper window.info: ${JSON.stringify(end)})`);
    if (end && end.minimized) genieNp = { hwnd, rect: pre.rect };

    // Where the window funnels through: from its old top edge down to above the
    // Dock's icons and labels (which change as the new tile arrives), as wide as
    // the window and its new tile.
    const tile = await extwinTileOf(dock, hwnd).catch(() => null);
    const tileRect = tile ? await screenRect(dock, tile.selector).catch(() => null) : null;
    const bar = await screenRect(dock, '[data-testid="dock"]').catch(() => null);
    const left = Math.min(pre.rect.x, tileRect ? tileRect.x : pre.rect.x);
    const right = Math.max(pre.rect.x + pre.rect.w, tileRect ? tileRect.x + tileRect.w : 0);
    const bottom = bar ? bar.y - Math.round(72 * scr.scale) : scr.y + scr.h;
    const region = cellRegion({ x: left, y: pre.rect.y, w: right - left, h: bottom - pre.rect.y }, scr);
    const regionCells = Math.max(0, region.x1 - region.x0) * Math.max(0, region.y1 - region.y0);
    const r3 = (v) => (v === null ? null : +v.toFixed(3));
    const judged = frames.map((f) => ({
      id: f.id,
      ms: [f.t0 - startedAt, f.t1 - startedAt],
      changedSinceBefore: r3(changedShare(before && before.cells, f.cells, region)),
      differsFromAfter: r3(changedShare(f.cells, after.cells, region)),
    }));
    // Drawn mid-way: unlike the screen before (Notepad whole) and after (Notepad gone).
    const SHOWN = 0.02;
    const drawn = judged.filter((j) => j.changedSinceBefore >= SHOWN && j.differsFromAfter >= SHOWN);
    const target = 0.4 * ((entry && entry.ms) || GENIE_MS);
    const mid = (j) => (j.ms[0] + j.ms[1]) / 2;
    const pick = [...(drawn.length ? drawn : judged)].sort((a, b) => Math.abs(mid(a) - target) - Math.abs(mid(b) - target))[0];
    if (pick) await publishGrab(pick.id, '09-genie-minimize');
    await dropGrabs();
    const contrast = r3(changedShare(before && before.cells, after.cells, region));
    if (regionCells < 4) problems.push(`Notepad (${JSON.stringify(pre.rect)}) leaves no room above the Dock (${JSON.stringify(bar)}) to see the animation in`);
    else if (startedAt && !frames.length) problems.push('no picture of the screen could be taken while it played');
    else if (startedAt && !drawn.length)
      problems.push(
        `none of the ${frames.length} pictures taken while it played shows it: between Notepad's old place and the Dock, each looks like the screen before or after (share of that area changed since before / different from after, per picture, ms since it started: ${JSON.stringify(judged)}; Notepad against what it uncovers: ${contrast})`,
      );
    const detail = {
      entry,
      screenshot: pick ? { ...pick, approxProgress: r3(mid(pick) / ((entry && entry.ms) || GENIE_MS)) } : null,
      frames: judged,
      clickToMinimizedMs: startedAt ? startedAt - clickedAt : null,
      region: { ...region, cells: regionCells, contrast },
      oldRect: pre.rect,
    };
    if (problems.length) throw new Error(`${problems.join('; ')}\n${JSON.stringify(detail)}`);
    return detail;
  }, { windowsOnly: true });

  await check('the minimized window’s Dock tile shows its snapshot', async () => {
    if (!genieNp) skip('Notepad was not minimized from the Dock (see the check above)');
    const dock = await surface('dock');
    let last = null;
    const tile = await until('a minimized-window tile for Notepad with its picture loaded', async () => {
      last = await extwinTileOf(dock, genieNp.hwnd);
      return last && last.img && last.img.complete && last.img.width > 16 && last.img.height > 16 ? last : null;
    }, 5000).catch(() => null);
    if (!tile) {
      if (!last) throw new Error(`no minimized-window tile (.dock-item[data-kind="extwin"]) for Notepad (window ${genieNp.hwnd}) in the Dock; extwin tiles: ${JSON.stringify(await extwinTiles(dock).catch((e) => e.message))}`);
      if (!last.img) throw new Error(`Notepad's minimized-window tile has no <img> of its snapshot: ${JSON.stringify(last)}`);
      throw new Error(`Notepad's minimized-window tile shows a picture of ${last.img.width}x${last.img.height} px (complete: ${last.img.complete}); it must be loaded and over 16 px: ${JSON.stringify(last)}`);
    }
    return { key: tile.key, label: tile.label, picture: tile.img };
  }, { windowsOnly: true });

  await check('restoring from the Dock plays the reverse Genie', async () => {
    if (!genieNp) skip('Notepad was not minimized from the Dock (see the check above)');
    const { hwnd, rect } = genieNp;
    const dock = await surface('dock');
    const tile = await extwinTileOf(dock, hwnd);
    if (!tile) throw new Error(`no minimized-window tile (.dock-item[data-kind="extwin"]) for Notepad to click; extwin tiles: ${JSON.stringify(await extwinTiles(dock))}`);
    await genieMark();
    await osClick(dock, tile.selector);
    const entry = await genieDone(hwnd, 'restore', 5000);
    const problems = genieProblems(entry, 'yourmac');
    const fg = await until('Notepad in front', fgIsNotepad, 4000).catch(() => null);
    if (!fg) problems.push(`Notepad is not in front after the restore: ${JSON.stringify(await input.cmd('fg').catch((e) => e.message))}`);
    let now = null;
    const placed = await until('Notepad back where it was', async () => {
      now = await winInfo(hwnd);
      return now && !now.minimized && sameBox(now.rect, rect);
    }, 3000).then(() => true, () => false);
    if (!placed) problems.push(`Notepad came back at ${JSON.stringify(now && now.rect)} (minimized: ${now && now.minimized}), not where it was before it was minimized, ${JSON.stringify(rect)} (±2 px)`);
    if (problems.length) throw new Error(`${problems.join('; ')}\nentry: ${JSON.stringify(entry)}`);
    return { entry, foreground: fg.title, rect: now.rect };
  }, { windowsOnly: true });

  await check('minimizing with the app’s own minimize button plays the Genie too', async () => {
    if (!np) skip('Notepad was not tracked');
    const hwnd = Number(np.hwnd);
    const w = await winInfo(hwnd);
    if (!w) throw new Error('the helper no longer knows Notepad');
    if (w.minimized) {
      // A check above left it minimized: bring it back plainly first.
      await H((h) => window.yourmac.desktop.helper('window.restore', { hwnd: h }), hwnd);
      await until('Notepad restored', async () => !(await winInfo(hwnd))?.minimized, 4000);
    }
    await bringNotepadForward();
    const button = await input.cmd(`caption-button ${hwnd} min`);
    await genieMark();
    await input.cmd(`click ${button.x} ${button.y}`);
    const problems = [];
    let entry = null;
    try {
      entry = await genieDone(hwnd, 'minimize', 5000);
    } catch (err) {
      problems.push(err.message);
    }
    if (entry) problems.push(...genieProblems(entry, 'external'));
    const minimized = await until('Notepad minimized', async () => (await winInfo(hwnd))?.minimized, 3000).then(() => true, () => false);
    if (!minimized) problems.push(`Notepad is not minimized after a click on its minimize button at ${button.x},${button.y} (found by ${button.via})`);
    // Back out of the Dock, so the checks after this one still have a Notepad.
    let restoredThrough = 'nothing: it did not minimize';
    if (minimized) {
      const dock = await surface('dock');
      const tile = await until('its minimized-window tile', () => extwinTileOf(dock, hwnd), 4000).catch(() => null);
      restoredThrough = tile ? tile.key : npKey ? npKey : 'the helper (no Dock tile to click)';
      if (tile || npKey) await osClick(dock, tile ? tile.selector : npSel());
      else await H((h) => window.yourmac.desktop.helper('window.restore', { hwnd: h }), hwnd);
      const back = await until('Notepad back in front', async () => {
        const i = await winInfo(hwnd);
        return i && !i.minimized && (await fgIsNotepad());
      }, 6000).then(() => true, () => false);
      if (!back) problems.push(`clicking ${restoredThrough} in the Dock did not bring Notepad back to the front`);
    }
    if (problems.length) throw new Error(`${problems.join('; ')}\nbutton: ${JSON.stringify(button)}\nentry: ${JSON.stringify(entry)}`);
    return { button, entry, restoredThrough };
  }, { windowsOnly: true });

  await check('a Windows app bounces in the Dock while it starts', async () => {
    if (!apps.length) skip('no app list');
    const windows = await trackedWindows();
    // Programs first: their windows are recognised by their program file.
    const candidates = [...LAUNCH_DESKTOP.map((n) => byName(apps, n)), ...LAUNCH_PACKAGED.map((id) => byAumid(apps, id))].filter(Boolean);
    const target = candidates.find((a) => !windows.some((w) => windowOf(w, a)));
    if (!target) skip(`no candidate is installed and closed: ${JSON.stringify(candidates.map((a) => a.name))}`);
    const before = new Set(windows.map((w) => w.hwnd));
    const dock = await surface('dock');
    await dock.evaluate(installBounceWatch);
    await H(installWindowWatch);
    let first = null;
    let log = [];
    let opened = null;
    try {
      opened = await openFromSpotlight(target);
      first = await until(`a window of ${target.name}`, async () => (await H(() => window.__e2eNewWindows)).find((x) => windowOf(x, target)), 20000, 200);
      // Time for the bounce to stop: 2 s after the window appeared, and a little.
      await sleep(Math.max(0, first.at + 2300 - Date.now()));
    } catch (err) {
      // Whatever did open goes again.
      for (const x of await trackedWindows().catch(() => [])) if (!before.has(x.hwnd) && windowOf(x, target)) await closeTracked(x.hwnd);
      throw new Error(`${err.message}\napp: ${JSON.stringify(target)}\nvia: ${opened ? opened.via : 'not launched'}`);
    } finally {
      log = await dock
        .evaluate(() => {
          const b = window.__e2eBounce;
          if (!b) return [];
          b.obs.disconnect();
          return b.log;
        })
        .catch(() => []);
      await H(() => window.__e2eWindowWatch && window.__e2eWindowWatch()).catch(() => undefined);
    }
    const closed = await closeTracked(first.hwnd);
    const { pressedAt } = opened;
    const startIdx = log.findIndex((e) => e.at >= pressedAt - 100 && e.keys.length > 0);
    const startedAt = startIdx >= 0 ? log[startIdx].at : null;
    const stop = startIdx >= 0 ? log.slice(startIdx + 1).find((e) => e.keys.length === 0) : null;
    const stoppedAt = stop ? stop.at : null;
    const problems = [];
    if (startedAt === null) problems.push('its Dock tile never bounced (.dock-icon.bounce) between Enter and 2 s after its first window');
    else {
      if (startedAt - pressedAt > 1500) problems.push(`it started bouncing ${startedAt - pressedAt} ms after Enter (at most 1500)`);
      if (stoppedAt === null) problems.push(`it was still bouncing ${Date.now() - first.at} ms after its first window was tracked (at most 2000)`);
      else if (stoppedAt - first.at > 2000) problems.push(`it stopped bouncing ${stoppedAt - first.at} ms after its first window was tracked (at most 2000)`);
      else if (stoppedAt < first.at - 500 && stoppedAt - startedAt < 9500) problems.push(`it stopped bouncing ${first.at - stoppedAt} ms before its first window was tracked: it should bounce until the app is up`);
    }
    const detail = {
      app: { name: target.name, aumid: target.aumid, kind: target.kind },
      via: opened.via,
      window: brief(first),
      windowTrackedMs: first.at - pressedAt,
      bounceStartMs: startedAt === null ? null : startedAt - pressedAt,
      bounceStopMs: stoppedAt === null ? null : stoppedAt - pressedAt,
      timeline: log.map((e) => ({ ms: e.at - pressedAt, bouncing: e.keys })),
      closed,
    };
    if (problems.length) throw new Error(`${problems.join('; ')}\n${JSON.stringify(detail)}`);
    return detail;
  }, { windowsOnly: true });

  await check('Windows app icons are drawn full size, not on plates', async () => {
    if (!apps.length) skip('no app list');
    await store(`d.system.getState().setOverlay(null)`);
    const dock = await surface('dock');
    const dockTiles = await dock.evaluate(() =>
      [...document.querySelectorAll('.dock-item')].map((el) => {
        const svg = el.querySelector('.dock-icon > svg');
        const image = svg && svg.querySelector('image');
        return {
          key: el.getAttribute('data-key'),
          kind: el.getAttribute('data-kind'),
          label: (el.querySelector('.dock-label')?.textContent || '').trim(),
          fit: svg ? svg.getAttribute('data-fit') : null,
          // The icon's metadata travels in its URL's query (size, content box, opaque corners).
          icon: image ? (image.getAttribute('href') || '').split('?')[1] || '' : null,
        };
      }),
    );
    const want = await store(`d.system.getState().externalApps.length`);
    await store(`d.system.getState().setOverlay('launchpad')`);
    let lp = [];
    try {
      const overlay = await surface('overlay');
      const read = () =>
        overlay.evaluate(() =>
          [...document.querySelectorAll('[data-testid="launchpad"] .lp-tile')].map((el) => {
            const svg = el.querySelector('.lp-icon svg');
            return { name: (el.querySelector('.lp-name')?.textContent || '').trim(), fit: svg ? svg.getAttribute('data-fit') : null };
          }),
        );
      lp = await until(`Launchpad tiles for all ${want} Windows apps`, async () => {
        const t = await read();
        return t.filter((x) => x.fit).length >= want && t;
      }, 8000).catch(() => read());
    } finally {
      await store(`d.system.getState().setOverlay(null)`).catch(() => undefined);
      await until('Launchpad to close', () => store(`d.system.getState().overlay === null`), 4000).catch(() => undefined);
    }
    const fits = {};
    for (const t of lp) fits[t.fit || 'built-in'] = (fits[t.fit || 'built-in'] || 0) + 1;
    const problems = [];
    const icons = [];
    for (const [name, a] of [['Microsoft Edge', apps.find(isEdgeApp)], ['File Explorer', apps.find(isExplorerApp)]]) {
      if (!a) {
        problems.push(`${name} is not in the app list`);
        continue;
      }
      const tile = dockTiles.find((t) => t.key === `ext:${a.target}`) || dockTiles.find((t) => (t.kind === 'external' || t.kind === 'extapp') && sameName(t.label, a.name));
      // Edge is in the Dock as the default browser; if another browser is, its Launchpad tile shows the same icon.
      const where = tile ? 'Dock' : 'Launchpad (it is not in the Dock)';
      const it = tile || lp.find((t) => sameName(t.name, a.name));
      if (!it) {
        problems.push(`${name} has neither a Dock tile nor a Launchpad tile`);
        continue;
      }
      icons.push({ name, where, fit: it.fit, icon: it.icon });
      if (!it.fit) problems.push(`${name}'s ${where} icon has no data-fit: NativeAppIcon must say how it drew the icon`);
      else if (it.fit !== 'full' && it.fit !== 'squircle') problems.push(`${name}'s ${where} icon is drawn as "${it.fit}", not full size or as a squircle (icon metadata: ${it.icon})`);
    }
    const plates = lp.filter((t) => t.fit === 'plate').map((t) => t.name);
    if (problems.length) throw new Error(`${problems.join('; ')}\nicons: ${JSON.stringify(icons)}\nLaunchpad fits: ${JSON.stringify(fits)}\nplates: ${JSON.stringify(plates.slice(0, 40))}\nDock tiles: ${JSON.stringify(dockTiles)}`);
    return { icons, launchpadFits: fits, launchpadTiles: lp.length, plates: plates.slice(0, 20) };
  }, { windowsOnly: true });

  await check('idle CPU and memory', async () => {
    await store(`d.system.getState().setOverlay(null)`);
    await sleep(15000);
    const sample = () =>
      app.evaluate(({ app: a }) => {
        const m = a.getAppMetrics();
        return { cpu: m.reduce((s, p) => s + p.cpu.percentCPUUsage, 0), memKB: m.reduce((s, p) => s + p.memory.workingSetSize, 0), processes: m.length };
      });
    await sample();
    const helperBefore = IS_WIN ? await input.cmd('proc yourmac-helper') : null;
    await sleep(10000);
    const s = await sample();
    const helperAfter = IS_WIN ? await input.cmd('proc yourmac-helper') : null;
    const helperCpu = helperAfter ? ((helperAfter.cpuSeconds - helperBefore.cpuSeconds) / 10) * 100 : 0;
    const r = {
      electronCpuPercent: +s.cpu.toFixed(2),
      helperCpuPercent: +helperCpu.toFixed(2),
      electronMemoryMB: Math.round(s.memKB / 1024),
      helperMemoryMB: helperAfter ? Math.round(helperAfter.workingSet / 1048576) : null,
      electronProcesses: s.processes,
      note: 'dev server build, software rendering on the CI machine',
    };
    if (r.electronCpuPercent + r.helperCpuPercent > 5) throw new Error(`busy while idle: ${JSON.stringify(r)}`);
    return r;
  });

  // ---- getting out: the emergency exit and a crash both restore Windows
  await check('Ctrl+Alt+Shift+Backspace quits YourMac and restores Windows', async () => {
    const proc = app.process();
    const exited = new Promise((r) => proc.once('exit', r));
    await input.chord('ctrl', 'alt', 'shift', 'back');
    await Promise.race([exited, sleep(10000).then(() => Promise.reject(new Error('YourMac did not quit within 10 s')))]);
    const s = await until('the taskbar and work area to be restored', async () => {
      const st = await input.cmd('shell');
      return st.taskbarVisible === baseline.taskbarVisible && st.autoHide === baseline.autoHide && sameRect(st.workArea, baseline.workArea) ? st : null;
    }, 8000);
    app = null;
    // And Windows' own minimize animation, which YourMac turned off for the Genie.
    const minimizeAnimation = await animRestored('after the emergency exit');
    return { baseline, after: s, minimizeAnimation };
  }, { windowsOnly: true });

  await check('killing YourMac from outside (taskkill /F /T) restores Windows by itself', async () => {
    if (app) skip('YourMac is still running after the emergency exit check');
    const problems = [];
    const animErr = animError();
    if (animErr) problems.push(animErr);
    else {
      // A failure above may have left it off: start from the baseline, so the watchdog has the right value to put back.
      const cur = await input.cmd('anim');
      if (cur.minAnimate !== anim.baseline) await input.cmd(`anim-set ${anim.baseline}`);
    }
    await launch();
    await until('the taskbar to hide', async () => {
      const st = await input.cmd('shell');
      return !st.taskbarVisible && st.autoHide;
    }, 15000);
    // YourMac turns Windows' minimize animation off again, so putting it back below means something.
    let animWhileRunning = null;
    if (!animErr) {
      await until('YourMac to turn Windows’ own minimize animation off', async () => {
        animWhileRunning = (await input.cmd('anim')).minAnimate;
        return animWhileRunning === 0;
      }, 10000).catch(() => problems.push(`YourMac did not turn Windows’ own minimize animation off after starting again (iMinAnimate ${animWhileRunning})`));
    }
    const pid = app.process().pid;
    const t0 = Date.now();
    execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
    const s = await until('the watchdog to restore Windows', async () => {
      const st = await input.cmd('shell');
      return st.taskbarVisible === baseline.taskbarVisible && st.autoHide === baseline.autoHide && sameRect(st.workArea, baseline.workArea) ? st : null;
    }, 10000, 100);
    const restoredAfterMs = Date.now() - t0;
    app = null;
    let minimizeAnimation = null;
    if (!animErr) {
      minimizeAnimation = await animRestored('after the kill (by the watchdog)').catch((e) => {
        problems.push(e.message);
        return null;
      });
    }
    if (problems.length) throw new Error(`${problems.join('; ')}\ntaskbar and work area restored after ${restoredAfterMs} ms: ${JSON.stringify(s)}`);
    return { restoredAfterMs, after: s, minimizeAnimation: { whileRunning: animWhileRunning, ...minimizeAnimation } };
  }, { windowsOnly: true });
}

main()
  .catch((err) => {
    counts.failed++;
    emit({ test: 'test run', ok: false, detail: String((err && err.stack) || err).slice(0, 1500) });
  })
  .finally(async () => {
    if (IS_WIN) {
      try {
        execFileSync('taskkill', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' });
      } catch {
        /* not running */
      }
    }
    if (app) {
      await app.close().catch(() => undefined);
      // The helper puts Windows' minimize animation back as it exits: let it, before the line below.
      if (IS_WIN) await sleep(1500);
    }
    // The minimize animation as this machine had it before the test (the test may have turned it on).
    if (IS_WIN && anim && !anim.error) {
      const now = await input.cmd('anim', 5000).catch(() => null);
      if (now && now.minAnimate !== anim.original) {
        const set = await input.cmd(`anim-set ${anim.original}`, 5000).catch((e) => ({ error: e.message }));
        emit({ info: 'minimize animation put back as it was before the test', was: now.minAnimate, ...set });
      }
    }
    vite?.kill();
    input.close();
    emit({ summary: true, ...counts, seconds: (Date.now() - started) / 1000 });
    process.exit(counts.failed ? 1 : 0);
  });
