'use strict';
/**
 * Shell mode: YourMac as the Windows desktop instead of one full-screen window.
 *
 * One hidden "host" page runs the whole React app. It opens every other window
 * with window.open('about:blank', name) and draws into it, so all windows share
 * one JavaScript state:
 *
 *   surface:desktop:<display>   wallpaper and desktop icons, just above Windows' desktop
 *   surface:menubar:<display>   the menu bar, always on top, space reserved with an AppBar
 *   surface:dock:<display>      the Dock, always on top, space reserved with an AppBar
 *   surface:overlay:<display>   Spotlight, Launchpad, Mission Control, menus, alerts
 *   win:<id>                    one native window per YourMac app window
 *
 * This module decides how each of those windows is created, relays their
 * events to the host page, and talks to the native helper for everything
 * Electron cannot do (other apps' windows, AppBars, taskbar, global keys).
 */
const { BrowserWindow, screen, desktopCapturer, app, shell } = require('electron');
const { LOOK_COMMANDS, lookArgs } = require('./chrome-args.cjs');
const { DEEP_THEME_COMMANDS, createDeepTheme } = require('./deep-theme.cjs');
const { POINTER_COMMANDS, POINTER_TIMEOUTS, pointerArgs } = require('./pointer-args.cjs');

const MENUBAR_H = 24;
const WM_NCLBUTTONDBLCLK = 0x00a3;

/** Windows 11 22H2 or later: acrylic window backgrounds are available. */
function hasAcrylic() {
  if (process.platform !== 'win32') return false;
  const build = Number(require('os').release().split('.')[2] || 0);
  return build >= 22621;
}
const DOCK_WINDOW = 220; // tall enough for magnified icons, labels and stacks

function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? Number(buf.readBigInt64LE(0)) : buf.readInt32LE(0);
}

function displayList() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d) => ({
    id: String(d.id),
    bounds: d.bounds,
    workArea: d.workArea,
    scaleFactor: d.scaleFactor,
    primary: d.id === primary,
    label: d.label || '',
  }));
}

function displayById(id) {
  return screen.getAllDisplays().find((d) => String(d.id) === String(id)) || screen.getPrimaryDisplay();
}

function createDesktop({ handle, appUrl, preload, helper, devTools, log }) {
  let host = null;
  const windows = new Map(); // frame name -> BrowserWindow
  const prepared = new Map(); // frame name -> options from the host page
  const closing = new Set();
  // Where each surface window belongs. When the work area changes (our own
  // AppBars, the taskbar), Chromium moves windows that overlap the reserved
  // space into the work area; the menu bar and Dock must stay where they are.
  const surfaceBounds = new Map();
  const desired = { appbars: new Map(), taskbar: null, hotkeys: null };
  let helperOk = false;

  const emit = (evt) => {
    if (host && !host.isDestroyed()) host.webContents.send('desktop:event', evt);
  };

  const childPrefs = () => ({
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webviewTag: true,
    spellcheck: false,
    backgroundThrottling: false,
    devTools,
  });

  function surfaceOptions(kind, displayId, opts) {
    const d = displayById(displayId);
    const b = d.bounds;
    const common = {
      frame: false,
      show: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      thickFrame: false,
      title: `YourMac ${kind}`,
      webPreferences: childPrefs(),
    };
    switch (kind) {
      case 'desktop':
        return { ...common, ...b, focusable: false, backgroundColor: '#000000' };
      case 'menubar':
        return { ...common, x: b.x, y: b.y, width: b.width, height: MENUBAR_H, focusable: false, alwaysOnTop: true, transparent: true, backgroundColor: '#00000000' };
      case 'dock':
        return { ...common, ...(opts.bounds || { x: b.x, y: b.y + b.height - DOCK_WINDOW, width: b.width, height: DOCK_WINDOW }), focusable: false, alwaysOnTop: true, transparent: true, backgroundColor: '#00000000' };
      case 'overlay':
        return { ...common, ...b, focusable: true, alwaysOnTop: true, transparent: true, backgroundColor: '#00000000' };
      default:
        return null;
    }
  }

  function appWindowOptions(o) {
    const resizable = o.resizable !== false;
    // Translucent apps (Finder, Notes...) get Windows' own blur behind them where it exists.
    const acrylic = !!o.vibrant && hasAcrylic();
    return {
      x: Math.round(o.x),
      y: Math.round(o.y),
      width: Math.max(80, Math.round(o.w)),
      height: Math.max(60, Math.round(o.h)),
      minWidth: Math.round(o.minWidth || 240),
      minHeight: Math.round(o.minHeight || 160),
      frame: false,
      show: false,
      skipTaskbar: true,
      resizable,
      // Zoom is YourMac's own (fill the work area). A Windows maximize would
      // also bring Windows' snap behaviour and square corners with it.
      maximizable: false,
      minimizable: true,
      fullscreenable: resizable,
      thickFrame: true,
      roundedCorners: true,
      title: o.title || 'YourMac',
      backgroundColor: acrylic ? '#00000000' : typeof o.background === 'string' ? o.background : '#ffffff',
      ...(acrylic ? { backgroundMaterial: 'acrylic' } : {}),
      webPreferences: childPrefs(),
    };
  }

  // Windows keeps a normal window at least about 39 px tall (Electron issues
  // 5053 and 32171), so a bar may come out taller than asked. Its page only
  // takes clicks where something is drawn, so the extra strip is harmless.
  const MIN_NATIVE_HEIGHT = 48;
  const fits = (b, want) =>
    b.x === want.x &&
    b.y === want.y &&
    b.width === want.width &&
    (b.height === want.height || (want.height < MIN_NATIVE_HEIGHT && b.height > want.height && b.height <= MIN_NATIVE_HEIGHT));
  const ON_TOP = /^surface:(menubar|dock|overlay):/;

  // Chromium moves every normal window into the work area when the work area
  // changes (our own AppBars change it) and then ignores move requests until
  // its next task (HWNDMessageHandler::OnWindowPosChanging). So the surfaces
  // are put back a little later, and again once things have settled.
  const corrections = new Map();
  let placeTimers = [];
  function placeSurfacesSoon() {
    for (const t of placeTimers) clearTimeout(t);
    placeTimers = [120, 700].map((ms) => setTimeout(placeSurfaces, ms));
  }
  function placeSurfaces() {
    const now = Date.now();
    for (const [name, child] of windows) {
      if (!name.startsWith('surface:') || child.isDestroyed()) continue;
      const want = surfaceBounds.get(name);
      const b = child.getBounds();
      if (want && !fits(b, want)) {
        const recent = (corrections.get(name) || []).filter((t) => now - t < 3000);
        if (recent.length >= 8) {
          log(`${name}: keeps moving to ${JSON.stringify(b)}, wanted ${JSON.stringify(want)}`);
        } else {
          recent.push(now);
          child.setBounds(want);
        }
        corrections.set(name, recent);
      }
      if (ON_TOP.test(name) && child.isVisible()) keepOnTop(child);
    }
  }
  // Electron's default always-on-top level ("floating") also moves a window
  // behind the Windows taskbar whenever it is shown or activated
  // (NativeWindowViews::MoveBehindTaskBarIfNeeded). With the taskbar hidden
  // that drops our bars out of the always-on-top band, so they use a level
  // Electron does not tie to the taskbar.
  const TOP_LEVEL = 'pop-up-menu';
  /** Makes sure Windows still has the window in the always-on-top band. */
  function keepOnTop(child) {
    if (child.isDestroyed()) return;
    // setAlwaysOnTop(true) does nothing if Electron already thinks it is on top,
    // so the flag is cleared first: that always reaches Windows.
    child.setAlwaysOnTop(false);
    child.setAlwaysOnTop(true, TOP_LEVEL);
  }
  /**
   * Without a GPU, Chromium shows a transparent window as a layered window and
   * redraws it with every frame. Switching clicks on or off changes the layered
   * style, which blanks the window until the next frame, and a page that is
   * not changing draws none. So ask for one. Harmless with a GPU.
   */
  function setClickThrough(w, ignore, forward) {
    if (ignore) w.setIgnoreMouseEvents(true, forward ? { forward: true } : undefined);
    else w.setIgnoreMouseEvents(false);
    w.webContents.invalidate();
  }

  function keepInPlace(name, child) {
    child.on('move', placeSurfacesSoon);
    child.on('resize', placeSurfacesSoon);
  }

  function wire(name, child) {
    windows.set(name, child);
    const isApp = name.startsWith('win:');
    child.on('focus', () => emit({ type: 'focus', name }));
    child.on('blur', () => emit({ type: 'blur', name }));
    child.on('closed', () => {
      windows.delete(name);
      closing.delete(name);
      surfaceBounds.delete(name);
      emit({ type: 'closed', name });
    });
    if (process.env.YOURMAC_DEBUG_INPUT === '1') {
      // Test builds: every key Chromium receives, and where Electron puts focus.
      child.webContents.on('before-input-event', (_e, i) => log(`[input] ${name} ${i.type} ${i.key}`));
      child.on('focus', () => log(`[input] ${name} window focus`));
      child.on('blur', () => log(`[input] ${name} window blur`));
      child.on('show', () => log(`[input] ${name} window show`));
      child.on('hide', () => log(`[input] ${name} window hide`));
    }
    if (!isApp) {
      if (ON_TOP.test(name)) child.setAlwaysOnTop(true, TOP_LEVEL);
      keepInPlace(name, child);
      // Chromium can place a new window inside the work area (below our own
      // menu bar's reserved strip) without a move event: put it where it belongs.
      placeSurfacesSoon();
      child.webContents.once('did-finish-load', placeSurfacesSoon);
      child.once('show', placeSurfacesSoon);
      return;
    }
    let t = null;
    const bounds = () => {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        if (!child.isDestroyed()) emit({ type: 'bounds', name, bounds: child.getBounds(), maximized: child.isMaximized() });
      }, 30);
    };
    child.on('move', bounds);
    child.on('resize', bounds);
    for (const ev of ['minimize', 'restore', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
      child.on(ev, () => emit({ type: ev, name, bounds: child.getBounds() }));
    }
    child.on('close', (e) => {
      // Alt+F4 and similar: ask the app first (unsaved changes), like the red button.
      if (!closing.has(name)) {
        e.preventDefault();
        emit({ type: 'close-request', name });
      }
    });
    // The Windows window menu on right-clicking the title bar would break the illusion.
    child.on('system-context-menu', (e) => e.preventDefault());
    if (process.platform === 'win32') {
      // Double-clicking a drag region: Windows would maximize (the window is not
      // maximizable, so it does nothing); do what the person chose instead.
      child.hookWindowMessage(WM_NCLBUTTONDBLCLK, () => emit({ type: 'titlebar-dblclick', name }));
    }
  }

  function openHandler({ url, frameName }) {
    if (url !== 'about:blank') {
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    }
    const opts = prepared.get(frameName);
    prepared.delete(frameName);
    if (!opts) return { action: 'deny' };
    let options = null;
    const m = /^surface:(desktop|menubar|dock|overlay):(.+)$/.exec(frameName);
    if (m) options = surfaceOptions(m[1], m[2], opts);
    else if (/^win:[\w-]+$/.test(frameName)) options = appWindowOptions(opts);
    if (!options) return { action: 'deny' };
    if (m) surfaceBounds.set(frameName, { x: options.x, y: options.y, width: options.width, height: options.height });
    return { action: 'allow', outlivesOpener: false, overrideBrowserWindowOptions: options };
  }

  async function placeDesktop(child) {
    if (!helperOk || child.isDestroyed()) return;
    try {
      await helper.call('window.placeAboveDesktop', { hwnd: hwndOf(child) });
    } catch (err) {
      log(`placeAboveDesktop: ${err.message}`);
    }
  }

  async function focusNative(child) {
    if (child.isDestroyed()) return false;
    const pending = genieRestores.get(child);
    if (pending) {
      // The helper is playing the restore animation; it brings the window up at
      // the end, and the 'restore' event finishes the focus (see expectRestore).
      pending.focus = true;
      return true;
    }
    if (child.isMinimized()) child.restore();
    if (!child.isVisible()) child.show();
    child.focus();
    let ok = child.isFocused();
    if (helperOk) {
      // isFocused() only means active within YourMac's own thread: Windows'
      // foreground lock can keep another app in front. The helper checks the real
      // foreground window and gets past the lock (a no-op if already in front).
      try {
        ok = !!(await helper.call('window.focus', { hwnd: hwndOf(child) })).foreground;
      } catch {
        ok = false;
      }
    }
    // Activating the window does not always focus the page inside it.
    if (!child.isDestroyed()) child.webContents.focus();
    return ok;
  }

  async function capture(child, max = 480) {
    const img = await child.webContents.capturePage();
    const size = img.getSize();
    const scale = Math.min(1, max / Math.max(size.width, size.height, 1));
    return (scale < 1 ? img.resize({ width: Math.round(size.width * scale), quality: 'good' }) : img).toDataURL();
  }

  // ------------------------------------------------------------ AppBars

  async function applyAppBar(id, spec) {
    if (!helperOk) return null;
    const d = displayById(spec.displayId);
    const phys = screen.dipToScreenRect(null, d.bounds);
    const res = await helper.call('appbar.set', {
      id,
      edge: spec.edge,
      x: phys.x + Math.round(phys.width / 2),
      y: phys.y + Math.round(phys.height / 2),
      thickness: Math.max(1, Math.round(spec.thickness * d.scaleFactor)),
    });
    const r = res.rect;
    return screen.screenToDipRect(null, { x: r.x, y: r.y, width: r.w, height: r.h });
  }

  async function reapply() {
    for (const [id, spec] of desired.appbars) await applyAppBar(id, spec).catch((e) => log(`appbar ${id}: ${e.message}`));
    if (desired.taskbar) await helper.call('taskbar.hide', desired.taskbar).catch((e) => log(`taskbar: ${e.message}`));
    if (desired.hotkeys) await helper.call('hotkeys.set', desired.hotkeys).catch((e) => log(`hotkeys: ${e.message}`));
    for (const [name, child] of windows) if (name.startsWith('surface:desktop:')) void placeDesktop(child);
  }

  // ------------------------------------------------------------ Genie
  //
  // The helper plays the Genie (or Scale) for minimizing and restoring real
  // windows, other apps' and YourMac's own (src/shell/native/genie.ts). The page
  // gives Dock tile rects in DIPs; the helper works in physical pixels.

  const MAX_COORD = 1e6;
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < MAX_COORD;

  /** A rect {x,y,w,h} in DIPs from the page -> physical pixels for the helper. Throws on anything else. */
  function physRect(r, what) {
    if (!r || typeof r !== 'object' || !isNum(r.x) || !isNum(r.y) || !isNum(r.w) || !isNum(r.h) || r.w <= 0 || r.h <= 0) {
      throw new Error(`${what} must be a rectangle {x, y, w, h}`);
    }
    if (process.platform !== 'win32') return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
    const p = screen.dipToScreenRect(null, { x: r.x, y: r.y, width: r.w, height: r.h });
    return { x: p.x, y: p.y, w: Math.max(1, p.width), h: Math.max(1, p.height) };
  }

  const EFFECTS = new Set(['genie', 'scale', 'off']);
  const SIDES = new Set(['bottom', 'left', 'right']);

  /** Checks the page's "genie.configure" arguments and converts their rects. */
  function genieArgs(a) {
    if (!a || typeof a !== 'object' || !EFFECTS.has(a.effect)) throw new Error('effect must be genie, scale or off');
    const out = { effect: a.effect };
    if (a.durationMs !== undefined) {
      if (!isNum(a.durationMs)) throw new Error('durationMs must be a number');
      out.durationMs = Math.round(a.durationMs);
    }
    if (a.side !== undefined) {
      if (!SIDES.has(a.side)) throw new Error('side must be bottom, left or right');
      out.side = a.side;
    }
    // null is passed through: it clears the helper's value (the page sends every
    // destination each time, so none that is no longer meant stays in force).
    if (a.fallback === null) out.fallback = null;
    else if (a.fallback !== undefined) out.fallback = physRect(a.fallback, 'fallback');
    if (a.targets === null) out.targets = null;
    else if (a.targets !== undefined) {
      if (typeof a.targets !== 'object' || Array.isArray(a.targets)) throw new Error('targets must map window handles to rectangles');
      const targets = {};
      const keys = Object.keys(a.targets);
      if (keys.length > 4096) throw new Error('too many targets');
      for (const k of keys) {
        if (!/^\d{1,20}$/.test(k)) throw new Error(`targets: ${k.slice(0, 24)} is not a window handle`);
        targets[k] = physRect(a.targets[k], `targets[${k}]`);
      }
      out.targets = targets;
    }
    return out;
  }

  // YourMac's own windows while the helper plays their restore animation:
  // child -> { focus, timer, done }. Focus requests wait until the window is back.
  const genieRestores = new Map();

  function expectRestore(child, focus, ms) {
    const done = () => {
      const p = genieRestores.get(child);
      if (!p || p.done !== done) return;
      genieRestores.delete(child);
      clearTimeout(p.timer);
      child.removeListener('restore', done);
      if (child.isDestroyed()) return;
      // The animation could not bring it back (helper gone): restore it plainly.
      if (child.isMinimized()) child.restore();
      if (p.focus) void focusNative(child);
    };
    const prev = dropRestore(child);
    const entry = { focus: focus || prev, timer: setTimeout(done, ms), done };
    genieRestores.set(child, entry);
    child.once('restore', done);
    return entry;
  }

  /** Forgets a pending restore without acting on it. Returns whether a focus was asked for meanwhile. */
  function dropRestore(child) {
    const p = genieRestores.get(child);
    if (!p) return false;
    genieRestores.delete(child);
    clearTimeout(p.timer);
    if (!child.isDestroyed()) child.removeListener('restore', p.done);
    return p.focus;
  }

  /** The frame name of one of YourMac's own windows, by native handle. */
  function nameOfHwnd(hwnd) {
    for (const [name, child] of windows) {
      if (name.startsWith('win:') && !child.isDestroyed() && hwndOf(child) === hwnd) return name;
    }
    return null;
  }

  // ------------------------------------------------------------ helper

  // The helper speaks physical pixels; the page works in DIPs, like Electron.
  function withDip(info) {
    if (!info || !info.rect || process.platform !== 'win32') return info;
    const r = info.rect;
    const b = screen.screenToDipRect(null, { x: r.x, y: r.y, width: r.w, height: r.h });
    return { ...info, bounds: b };
  }

  async function startHelper() {
    if (!helper) return false;
    helper.on('log', log);
    helper.on('event', (event, data) => {
      if (event === 'window.created' || event === 'window.changed') data = withDip(data);
      else if (event === 'foreground' && data && data.app) data = { ...data, app: withDip(data.app) };
      else if ((event === 'genie.done' || event === 'genie.failed') && data && typeof data.hwnd === 'number') {
        // Say which of YourMac's own windows it was, so its Dock tile gets the picture.
        const name = nameOfHwnd(data.hwnd);
        if (name) data = { ...data, window: name };
      }
      if (event === 'emergency') {
        // The helper has already restored Windows. Leave at once.
        setTimeout(() => app.exit(0), 50);
        return;
      }
      // Our AppBars moved (the work area changed): Chromium will have moved the surfaces.
      if (event === 'appbar.changed') placeSurfacesSoon();
      emit({ type: 'helper', event, data });
    });
    helper.on('restarted', () => {
      helperOk = true;
      void reapply().then(() => emit({ type: 'helper-restarted' }));
    });
    helper.on('failed', () => {
      helperOk = false;
      emit({ type: 'helper-failed' });
    });
    try {
      const hello = await helper.start();
      helperOk = true;
      if (hello.recovered) emit({ type: 'helper', event: 'recovered', data: {} });
      return true;
    } catch (err) {
      log(`helper did not start: ${err.message}`);
      return false;
    }
  }

  // ------------------------------------------------------------ IPC

  const get = (name) => {
    const w = windows.get(String(name));
    if (!w || w.isDestroyed()) throw new Error(`no window ${name}`);
    return w;
  };

  handle('desktop:info', () => ({ displays: displayList(), helper: helperOk, menubarHeight: MENUBAR_H, dockWindow: DOCK_WINDOW, platform: process.platform }));

  handle('desktop:prepare', (_e, name, opts) => {
    if (typeof name !== 'string' || !/^(surface:(desktop|menubar|dock|overlay):[\w.-]+|win:[\w-]+)$/.test(name)) throw new Error('bad window name');
    prepared.set(name, opts && typeof opts === 'object' ? opts : {});
    return true;
  });

  handle('desktop:surface', async (_e, name, req = {}) => {
    const w = get(name);
    if (req.bounds) {
      surfaceBounds.set(name, { ...req.bounds });
      w.setBounds(req.bounds);
      placeSurfacesSoon();
    }
    const wasVisible = w.isVisible();
    if (req.mode && process.env.YOURMAC_DEBUG_INPUT === '1') log(`[input] ${name} mode ${req.mode}${wasVisible ? '' : ' (was hidden)'}`);
    switch (req.mode) {
      case 'hidden':
        w.setIgnoreMouseEvents(true);
        w.hide();
        break;
      case 'passthrough':
        setClickThrough(w, true, true);
        if (!w.isVisible()) w.showInactive();
        if (w.isAlwaysOnTop()) w.moveTop();
        break;
      case 'capture':
        setClickThrough(w, false);
        if (!w.isVisible()) w.showInactive();
        if (w.isAlwaysOnTop()) w.moveTop();
        break;
      case 'focus':
        setClickThrough(w, false);
        // Show it through Electron first. On Windows moveTop() makes a hidden
        // window visible by itself (SWP_SHOWWINDOW) without telling Chromium,
        // which then keeps the page hidden: no frames and no keyboard focus.
        if (!w.isVisible()) w.show();
        w.moveTop();
        await focusNative(w);
        break;
      case 'show':
        if (!w.isVisible()) w.showInactive();
        if (name.startsWith('surface:desktop:')) await placeDesktop(w);
        break;
      default:
        break;
    }
    if (typeof req.focusable === 'boolean') w.setFocusable(req.focusable);
    // A bar or overlay that has just appeared goes back to the top band if it left it.
    if (!wasVisible && w.isVisible() && ON_TOP.test(name)) keepOnTop(w);
    return true;
  });

  handle('desktop:window', async (_e, name, action, arg) => {
    const w = get(name);
    switch (action) {
      case 'show':
        w.show();
        return focusNative(w);
      case 'showInactive':
        w.showInactive();
        return true;
      case 'focus':
        return focusNative(w);
      case 'minimize': {
        // With a Dock tile to go into, the helper plays the Genie and minimizes.
        const to = arg && arg.to ? physRect(arg.to, 'to') : null;
        // Minimized again while the helper plays its restore: the window is still
        // minimized, so w.minimize() would do nothing and the restore would bring
        // it back. The helper cancels the restore it has not finished.
        const restoring = genieRestores.has(w);
        if (restoring) dropRestore(w);
        if (helperOk && (restoring || (to && !w.isMinimized()))) {
          try {
            const r = await helper.call('window.minimize', to ? { hwnd: hwndOf(w), to } : { hwnd: hwndOf(w) });
            if (r && r.ok) return true;
          } catch (err) {
            log(`genie minimize ${name}: ${err.message}`);
          }
        }
        w.minimize();
        return true;
      }
      case 'restore': {
        // arg: { from?: Dock tile rect, focus?: bring it to the front with the keyboard }.
        const from = arg && arg.from ? physRect(arg.from, 'from') : null;
        let focus = !!(arg && arg.focus);
        if (helperOk && from && w.isMinimized()) {
          // Expected before the request goes out: a focus request sent right
          // after this one must not restore the window while the helper is
          // about to animate it (focusNative waits for a pending restore).
          // The timer only matters if the helper goes away (slow motion with
          // Shift plays for up to 3 s).
          const entry = expectRestore(w, focus, 6000);
          try {
            const r = await helper.call('window.restore', { hwnd: hwndOf(w), from });
            // It stays minimized until the animation ends.
            if (r && r.ok && r.animated) return true;
            // No longer ours: minimized again meanwhile (the helper dropped the
            // restore), back already, or a newer restore took over. Nothing to do.
            if (genieRestores.get(w) !== entry) return true;
            focus = dropRestore(w) || focus;
            if (r && r.ok) return focus ? focusNative(w) : true;
          } catch (err) {
            log(`genie restore ${name}: ${err.message}`);
            if (genieRestores.get(w) !== entry) return true;
            focus = dropRestore(w) || focus;
          }
        }
        if (focus) return focusNative(w);
        if (w.isMinimized()) w.restore();
        else if (!w.isVisible()) w.show();
        return true;
      }
      case 'hide':
        w.hide();
        return true;
      case 'maximize':
        if (w.isMaximized()) w.unmaximize();
        else w.maximize();
        return w.isMaximized();
      case 'fullscreen':
        w.setFullScreen(!!arg);
        return true;
      case 'setBounds':
        if (arg && typeof arg === 'object') w.setBounds({ x: Math.round(arg.x), y: Math.round(arg.y), width: Math.round(arg.w), height: Math.round(arg.h) }, false);
        return true;
      case 'setTitle':
        w.setTitle(String(arg || 'YourMac'));
        return true;
      case 'setBackground':
        w.setBackgroundColor(String(arg || '#ffffff'));
        return true;
      case 'setResizable':
        w.setResizable(!!arg);
        return true;
      case 'capture':
        return capture(w, Number(arg) || 480);
      case 'close':
        closing.add(name);
        w.close();
        return true;
      case 'bounds':
        return w.getBounds();
      default:
        throw new Error(`unknown action ${action}`);
    }
  });

  handle('desktop:appbar', async (_e, id, spec) => {
    if (!spec) {
      desired.appbars.delete(id);
      if (helperOk) await helper.call('appbar.remove', { id });
      return null;
    }
    desired.appbars.set(id, spec);
    const granted = await applyAppBar(id, spec);
    placeSurfacesSoon();
    return granted;
  });

  // Other apps' windows, through the helper.
  const EXTERNAL = new Set([
    'windows.list',
    'window.focus',
    'window.minimize',
    'window.restore',
    'window.zoom',
    'window.close',
    'window.hide',
    'window.snapshot',
    'window.setBounds',
    'window.info',
    'windows.minimizeAll',
    'processes.list',
    'system.counters',
    'displays.list',
    'taskbar.status',
    'genie.configure',
    // The look of real apps' windows and per-user Windows settings (src/shell/native/windowsLook.ts).
    // The helper records every original first and puts it back on every way out.
    ...LOOK_COMMANDS,
    // Deep theme (Windhawk, opt-in; electron/deep-theme.cjs): download, then one elevated run.
    ...DEEP_THEME_COMMANDS,
    // YourMac's Mac-style pointers (src/shell/native/pointer.ts); recorded and undone like the tweaks.
    ...POINTER_COMMANDS,
  ]);
  const POINTER = new Set(POINTER_COMMANDS);
  const LOOK = new Set(LOOK_COMMANDS);
  const DEEP = new Set(DEEP_THEME_COMMANDS);
  const deepTheme = createDeepTheme({ call: (cmd, a, timeout) => helper.call(cmd, a, timeout), emit, log });
  // Creating the traffic-light overlays walks every top-level window.
  const SLOW = new Set(['window.snapshot', 'processes.list', 'chrome.configure']);
  handle('desktop:helper', async (_e, cmd, args) => {
    if (!EXTERNAL.has(cmd)) throw new Error(`not allowed: ${cmd}`);
    if (!helperOk) throw new Error('The Windows helper is not running.');
    if (DEEP.has(cmd)) return deepTheme(cmd, args);
    // Checked before anything else touches them: only known keys and values pass.
    if (LOOK.has(cmd)) args = lookArgs(cmd, args);
    if (POINTER.has(cmd)) return helper.call(cmd, pointerArgs(cmd, args), POINTER_TIMEOUTS[cmd]);
    args = args && typeof args === 'object' ? args : {};
    // Dock tile rects arrive in DIPs: the helper wants physical pixels.
    if (cmd === 'genie.configure') args = genieArgs(args);
    else if (cmd === 'window.minimize' && args.to !== undefined) args = { ...args, to: physRect(args.to, 'to') };
    else if (cmd === 'window.restore' && args.from !== undefined) args = { ...args, from: physRect(args.from, 'from') };
    const res = await helper.call(cmd, args, SLOW.has(cmd) ? 8000 : 4000);
    if (cmd === 'windows.list' && Array.isArray(res)) return res.map(withDip);
    if (cmd === 'window.info') return withDip(res);
    return res;
  });

  handle('desktop:taskbar', async (_e, hide, keepAtLogon) => {
    // Remember the wish even before the helper is up: it is applied when it starts.
    desired.taskbar = hide ? { keepAtLogon: !!keepAtLogon } : null;
    if (!helperOk) return null;
    const res = await helper.call(hide ? 'taskbar.hide' : 'taskbar.show', hide ? desired.taskbar : {});
    placeSurfacesSoon();
    return res;
  });

  handle('desktop:hotkeys', async (_e, config) => {
    desired.hotkeys = config && typeof config === 'object' ? { enabled: !!config.enabled, hotkeys: config.hotkeys || {} } : null;
    if (!helperOk) return null;
    return helper.call('hotkeys.set', desired.hotkeys || { enabled: false });
  });

  handle('desktop:hotkeysReset', () => (helperOk ? helper.call('hotkeys.reset') : null));

  handle('desktop:power', async (_e, action) => {
    if (!['lock', 'sleep', 'restart', 'shutdown', 'logout'].includes(action)) throw new Error('unknown power action');
    if (!helperOk) throw new Error('The Windows helper is not running.');
    return helper.call('power', { action });
  });

  handle('desktop:captureScreen', async (_e, displayId) => {
    const d = displayById(displayId);
    const size = { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
    if (!src) throw new Error('No screen to capture.');
    return src.thumbnail.toDataURL();
  });

  handle('desktop:cursor', () => screen.getCursorScreenPoint());

  // Icons of other apps' programs, for the Dock and the app switcher.
  const icons = new Map();
  handle('desktop:icon', async (_e, file) => {
    const p = String(file || '');
    if (!p || !require('path').isAbsolute(p)) return null;
    if (icons.has(p)) return icons.get(p);
    let url = null;
    try {
      url = (await app.getFileIcon(p, { size: 'large' })).toDataURL();
    } catch {
      url = null;
    }
    icons.set(p, url);
    return url;
  });

  // ------------------------------------------------------------ lifecycle

  let displayTimer = null;
  const onDisplays = () => {
    clearTimeout(displayTimer);
    displayTimer = setTimeout(() => emit({ type: 'displays', displays: displayList() }), 150);
  };

  async function start() {
    await startHelper();
    host = new BrowserWindow({
      show: false,
      width: 480,
      height: 320,
      skipTaskbar: true,
      frame: false,
      title: 'YourMac',
      webPreferences: { ...childPrefs() },
    });
    host.webContents.setWindowOpenHandler(openHandler);
    host.webContents.on('did-create-window', (child, details) => wire(details.frameName, child));
    if (process.env.YOURMAC_DEBUG_INPUT === '1') {
      host.webContents.on('before-input-event', (_e, i) => log(`[input] host ${i.type} ${i.key}`));
    }
    host.webContents.on('render-process-gone', (_e, details) => {
      log(`renderer gone: ${details.reason}`);
      // Without the host page nothing works: restore Windows and leave.
      void (helper && helperOk ? helper.stop() : Promise.resolve()).finally(() => app.exit(1));
    });
    host.on('closed', () => {
      host = null;
      app.quit();
    });
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
    screen.on('display-metrics-changed', onDisplays);
    screen.on('display-metrics-changed', placeSurfacesSoon);
    await host.loadURL(appUrl);
    return host;
  }

  async function stop() {
    if (helper && helperOk) await helper.stop();
    helperOk = false;
  }

  return {
    start,
    stop,
    get host() {
      return host;
    },
    emit,
  };
}

module.exports = { createDesktop, MENUBAR_H, DOCK_WINDOW };
