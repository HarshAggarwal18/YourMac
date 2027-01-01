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
 * the icon is YourMac's own artwork (AppIcon marks its svg with data-look; a
 * Windows app's icon does not), which tells a built-in copy from a real app
 * of the same name.
 */
async function spotlightRows(overlay, q) {
  await overlay.fill(SPOTLIGHT_FIELD, q, { timeout: 3000 });
  return until(`Spotlight results for "${q}"`, () =>
    overlay.evaluate(([sel, query]) => {
      const field = document.querySelector(sel);
      if (!field || field.value !== query) return null;
      const rows = [];
      let group = '';
      for (const block of document.querySelectorAll('[data-testid="spotlight"] .sp-list > div')) {
        const header = block.querySelector('.sp-group');
        if (header) group = header.textContent.trim();
        const row = block.querySelector('.sp-row');
        if (!row) continue;
        rows.push({ group, title: (row.querySelector('.sp-title')?.textContent || '').trim(), builtIn: !!row.querySelector('.sp-icon svg[data-look]') });
      }
      // The web search row is always there once the query is.
      return rows.length ? rows : null;
    }, [SPOTLIGHT_FIELD, q]), 3000, 60);
}
const topHit = (rows) => (rows[0] && rows[0].group === 'Top Hit' ? rows[0] : null);
const appRow = (r) => r.group === 'Top Hit' || r.group === 'Applications';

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
      // data-look test below cannot tell the copies apart either.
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
        const t = await overlay.evaluate(() =>
          [...document.querySelectorAll('[data-testid="launchpad"] .lp-tile')].map((el) => ({
            name: (el.querySelector('.lp-name')?.textContent || '').trim(),
            builtIn: !!el.querySelector('.lp-icon svg[data-look]'),
          })),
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
    const overlay = await openSpotlight();
    let via = 'a real Enter';
    try {
      const rows = await spotlightRows(overlay, app.name);
      const top = topHit(rows);
      // A built-in copy of the same name would open the real app through YourMac's redirect, not by its app id.
      if (!top || top.builtIn || !sameName(top.title, app.name)) throw new Error(`the Top Hit for "${app.name}" is ${JSON.stringify(top)}; rows: ${JSON.stringify(rows.slice(0, 4))}`);
      await input.chord('enter');
      const closed = await until('Spotlight to open the Top Hit', () => store(`d.system.getState().overlay === null`), 3000).then(() => true, () => false);
      if (!closed) {
        // Key routing has its own checks above; this one is about the launch.
        via = `Enter sent to the page (the real one did not reach Spotlight; keys: ${JSON.stringify(keysSeen(4))})`;
        await overlay.press(SPOTLIGHT_FIELD, 'Enter', { timeout: 3000 });
        await until('Spotlight to open the Top Hit', () => store(`d.system.getState().overlay === null`), 3000);
      }
    } catch (err) {
      await store(`d.system.getState().setOverlay(null)`).catch(() => undefined);
      throw err;
    }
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
