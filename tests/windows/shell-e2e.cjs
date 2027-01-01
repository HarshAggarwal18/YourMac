/**
 * Shell mode, end to end, on a real Windows desktop (GitHub's windows-latest
 * runner in CI). Starts YourMac as the desktop with the native helper, then
 * drives it the way a person would: real mouse clicks on the Dock, real key
 * presses for the global shortcuts, Notepad as a real Windows program. Windows
 * state (foreground window, taskbar, work area) is read independently of
 * YourMac by tests/windows/input.ps1.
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
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.join(__dirname, '..', '..');
const OUT = process.env.E2E_OUT || path.join(ROOT, 'shell-e2e');
const DEV_URL = process.env.YOURMAC_DEV_URL || 'http://127.0.0.1:5173';
const IS_WIN = process.platform === 'win32';
const VK = { ctrl: 'A2', shift: 'A0', alt: 'A4', win: '5B', tab: '09', space: '20', esc: '1B', back: '08', d: '44' };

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

/** Moves the real pointer onto the element (so the Dock magnifies and takes the mouse), then clicks it. */
async function osClick(page, selector) {
  let p = await screenPoint(page, selector);
  await input.cmd(`move ${p.x} ${p.y}`);
  await sleep(450);
  p = await screenPoint(page, selector);
  await input.cmd(`click ${p.x} ${p.y}`);
  return p;
}

async function screenshot(name) {
  const shot = await app.evaluate(async ({ desktopCapturer, screen }) => {
    const d = screen.getPrimaryDisplay();
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
    if (!src) return null;
    const img = src.thumbnail;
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
  });
  if (!shot) return;
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(shot.png, 'base64'));
  emit({ screenshot: name, jpeg: shot.jpeg, preview: shot.preview });
}

/**
 * A 64x48 sample of what is really on the primary screen (RGBA). Comparing two
 * tells whether an overlay YourMac reports as open was actually drawn.
 */
const screenCells = () =>
  app.evaluate(async ({ desktopCapturer, screen }) => {
    const d = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 64, height: 48 } });
    const src = sources.find((x) => x.display_id === String(d.id)) || sources[0];
    return src ? [...src.thumbnail.resize({ width: 64, height: 48 }).toBitmap()] : null;
  });
/** Share of the screen that visibly changed between two screenCells() samples. */
function changedShare(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 48) n++;
  return n / (a.length / 4);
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

// ----------------------------------------------------------------- checks

async function main() {
  const devServer = await ensureDevServer();
  // The CI runner keeps a log console on its desktop; it is not part of the test.
  if (IS_WIN) emit({ info: 'consoles', ...(await input.cmd('minimize-consoles')) });
  emit({ info: 'environment', platform: process.platform, node: process.version, devUrl: DEV_URL, devServer });
  const baseline = IS_WIN ? await input.cmd('shell') : null;
  if (baseline) emit({ info: 'baseline', ...baseline });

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
  let finderName = null;
  await check('Finder opens from the Dock as its own native window', async () => {
    const dock = await surface('dock');
    if (IS_WIN) await osClick(dock, '.dock-item[data-key="app:finder"]');
    else await dock.click('.dock-item[data-key="app:finder"]');
    const p = await until('a Finder window', async () => {
      for (const x of await pages()) {
        if (x.name.startsWith('win:') && (await x.page.evaluate(() => !!document.querySelector('[data-testid="finder"]')).catch(() => false))) return x;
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
    return { baseline, after: s };
  }, { windowsOnly: true });

  await check('killing YourMac from outside (taskkill /F /T) restores Windows by itself', async () => {
    if (app) skip('YourMac is still running after the emergency exit check');
    await launch();
    await until('the taskbar to hide', async () => {
      const st = await input.cmd('shell');
      return !st.taskbarVisible && st.autoHide;
    }, 15000);
    const pid = app.process().pid;
    const t0 = Date.now();
    execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
    const s = await until('the watchdog to restore Windows', async () => {
      const st = await input.cmd('shell');
      return st.taskbarVisible === baseline.taskbarVisible && st.autoHide === baseline.autoHide && sameRect(st.workArea, baseline.workArea) ? st : null;
    }, 10000, 100);
    app = null;
    return { restoredAfterMs: Date.now() - t0, after: s };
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
    if (app) await app.close().catch(() => undefined);
    vite?.kill();
    input.close();
    emit({ summary: true, ...counts, seconds: (Date.now() - started) / 1000 });
    process.exit(counts.failed ? 1 : 0);
  });
