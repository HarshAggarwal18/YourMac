/*
 * YourMac desktop shell for Windows (also runs on Linux for development).
 *
 * It shows the web desktop full screen in a frameless window and gives it a
 * small, explicit API (see electron/preload.cjs and src/system/native.ts):
 * real files, the installed Windows apps, a PowerShell-backed Terminal,
 * process and memory figures, brightness, and screenshots of its own window.
 *
 * YourMac paths look like a Mac's. They map to the host like this:
 *   /Users/<you>/...   <->  your home folder (C:\Users\<you>\...)
 *   /Volumes/C/...     <->  C:\...   (one entry per drive letter)
 *   /Volumes/Root/...  <->  /...     (Linux and macOS hosts)
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, protocol, session, Menu, nativeTheme, nativeImage } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { createPathMap } = require('./paths.cjs');
const { Helper, helperPath } = require('./helper.cjs');
const { createDesktop } = require('./desktop.cjs');
const { analyzeAlpha, iconQuery, metaFromHelper, validMeta } = require('./iconmeta.cjs');
const { createIcons } = require('./icons.cjs');

const IS_WIN = process.platform === 'win32';
const DEV_URL = process.env.YOURMAC_DEV_URL || '';
const APP_ORIGIN = 'app://yourmac';
const DIST = path.join(__dirname, '..', 'dist');

// No background calls to Google's component updater: YourMac doesn't phone home.
app.commandLine.appendSwitch('disable-component-update');
// Chromium stops painting windows it thinks are covered. Its guess is wrong for
// YourMac's transparent, always-on-top shell windows (the overlays stayed blank
// on Windows), so it is turned off there.
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'yourmac-file', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// ---------------------------------------------------------------- paths

const HOME = os.homedir();
const USER = (() => {
  try {
    return os.userInfo().username;
  } catch {
    return path.basename(HOME);
  }
})();
const { macHome: MAC_HOME, toHost, toMac } = createPathMap({ home: HOME, user: USER, platform: process.platform });

const HIDDEN = new Set([
  'desktop.ini',
  'thumbs.db',
  '$recycle.bin',
  'system volume information',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'dumpstack.log',
  'dumpstack.log.tmp',
  'recovery',
  'config.msi',
  'documents and settings',
  'appdata',
]);
const isHidden = (name) => name.startsWith('.') || name.startsWith('$') || HIDDEN.has(name.toLowerCase()) || /^ntuser\./i.test(name);
const LAUNCHABLE = /\.(lnk|exe|url|appref-ms)$/i;

const iconCache = new Map();
async function iconFor(host) {
  if (iconCache.has(host)) return iconCache.get(host);
  let url;
  try {
    const img = await app.getFileIcon(host, { size: 'large' });
    url = img.isEmpty() ? undefined : img.toDataURL();
  } catch {
    url = undefined;
  }
  iconCache.set(host, url);
  return url;
}

async function entryFor(host, macPath, st) {
  const name = path.basename(host) || macPath.split('/').pop() || host;
  const e = {
    name,
    path: macPath,
    kind: st.isDirectory() ? 'dir' : 'file',
    size: st.isDirectory() ? 0 : st.size,
    mtime: st.mtimeMs,
    hidden: isHidden(name),
  };
  if (e.kind === 'file' && IS_WIN && LAUNCHABLE.test(name)) {
    e.external = host;
    e.icon = await iconFor(host);
  }
  return e;
}

/** Turn Node errors into sentences a person can read in an alert. */
function friendly(err, p) {
  const where = p ? `“${p.split('/').pop()}”` : 'The item';
  switch (err && err.code) {
    case 'ENOENT':
      return `${where} can’t be found.`;
    case 'EEXIST':
      return `An item named ${where} already exists in this location.`;
    case 'EACCES':
    case 'EPERM':
      return `You don’t have permission to change ${where}.`;
    case 'EBUSY':
      return `${where} is in use by another app.`;
    case 'ENOTEMPTY':
      return `${where} isn’t empty.`;
    case 'ENOSPC':
      return 'There isn’t enough space on the disk.';
    default:
      return (err && err.message) || String(err);
  }
}

// ---------------------------------------------------------------- IPC plumbing

function trustedSender(event) {
  const url = (event.senderFrame && event.senderFrame.url) || '';
  if (event.senderFrame && event.senderFrame.parent) return false; // no subframes
  return url.startsWith(APP_ORIGIN + '/') || (DEV_URL && url.startsWith(DEV_URL));
}

/** Handlers return {ok, value} or {ok: false, error}; the preload turns that back into a value or an Error. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trustedSender(event)) return { ok: false, error: 'Not allowed' };
    try {
      return { ok: true, value: await fn(event, ...args) };
    } catch (err) {
      return { ok: false, error: friendly(err, typeof args[0] === 'string' ? args[0] : undefined) };
    }
  });
}

// ---------------------------------------------------------------- mode

// Shell mode makes YourMac the desktop (see electron/desktop.cjs). It needs the
// native helper, is off until the person agrees to it, and --classic always
// forces the single full-screen window.
const HELPER_EXE = helperPath(app);
const SHELL_PREF = path.join(app.getPath('userData'), 'shell.json');
function shellPref() {
  try {
    return JSON.parse(fs.readFileSync(SHELL_PREF, 'utf8')) || {};
  } catch {
    return {};
  }
}
const SHELL_AVAILABLE = IS_WIN ? !!HELPER_EXE : process.env.YOURMAC_SHELL === '1';
const MODE =
  !process.argv.includes('--classic') && SHELL_AVAILABLE && (shellPref().enabled === true || process.env.YOURMAC_SHELL === '1') ? 'shell' : 'classic';
let desktop = null;

ipcMain.on('yourmac:config', (event) => {
  event.returnValue = trustedSender(event)
    ? { platform: process.platform, mode: MODE, shellAvailable: SHELL_AVAILABLE, shellSeen: !!shellPref().seen }
    : null;
});
ipcMain.on('fs:toMac', (event, host) => {
  try {
    event.returnValue = trustedSender(event) && typeof host === 'string' && host ? toMac(host) : null;
  } catch {
    event.returnValue = null;
  }
});

// ---------------------------------------------------------------- filesystem

handle('fs:dirs', () => {
  // Some Linux setups report the home folder itself for unset XDG folders.
  const special = (name, fallback) => {
    try {
      const mac = toMac(app.getPath(name));
      return mac === MAC_HOME ? `${MAC_HOME}/${fallback}` : mac;
    } catch {
      return `${MAC_HOME}/${fallback}`;
    }
  };
  return {
    home: MAC_HOME,
    desktop: special('desktop', 'Desktop'),
    documents: special('documents', 'Documents'),
    downloads: special('downloads', 'Downloads'),
    pictures: special('pictures', 'Pictures'),
    music: special('music', 'Music'),
    movies: special('videos', 'Videos'),
    applications: '/Applications',
    trash: '/.Trash',
  };
});

handle('fs:list', async (_e, p) => {
  if (p === '/Volumes') return volumes().then((v) => v.map((x) => ({ name: x.name, path: x.path, kind: 'dir', size: 0, mtime: 0 })));
  const host = toHost(p);
  const names = await fsp.readdir(host);
  const out = [];
  for (const name of names) {
    const h = path.join(host, name);
    try {
      const st = await fsp.stat(h);
      out.push(await entryFor(h, path.posix.join(p, name), st));
    } catch {
      /* broken links, locked system files */
    }
  }
  return out;
});

handle('fs:stat', async (_e, p) => {
  try {
    const host = toHost(p);
    return await entryFor(host, p, await fsp.stat(host));
  } catch {
    return null;
  }
});

handle('fs:readText', async (_e, p) => {
  const host = toHost(p);
  const st = await fsp.stat(host);
  if (st.size > 20 * 1024 * 1024) throw new Error(`“${path.basename(host)}” is too large to open as text.`);
  return fsp.readFile(host, 'utf8');
});

handle('fs:writeText', async (_e, p, text) => {
  if (typeof text !== 'string') throw new Error('Invalid text');
  await fsp.writeFile(toHost(p), text, 'utf8');
});

handle('fs:writeDataUrl', async (_e, p, dataUrl) => {
  const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(String(dataUrl));
  if (!m) throw new Error('Invalid data');
  const buf = m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
  await fsp.writeFile(toHost(p), buf);
});

handle('fs:mkdir', async (_e, p) => {
  await fsp.mkdir(toHost(p));
});

handle('fs:rename', async (_e, from, to) => {
  const a = toHost(from);
  const b = toHost(to);
  if (fs.existsSync(b) && a.toLowerCase() !== b.toLowerCase()) {
    const err = new Error('exists');
    err.code = 'EEXIST';
    throw err;
  }
  try {
    await fsp.rename(a, b);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fsp.cp(a, b, { recursive: true, errorOnExist: true, force: false });
    await fsp.rm(a, { recursive: true });
  }
});

handle('fs:copy', async (_e, from, to) => {
  // Dragging an app out of /Applications makes a Windows shortcut.
  if (from.startsWith('/Applications/')) {
    const name = from.slice('/Applications/'.length);
    const found = (appsCache || []).find((a) => a.name === name);
    if (!found || !IS_WIN) throw new Error('Built-in YourMac apps can’t be copied to a Windows folder.');
    const target = toHost(to).replace(/\.lnk$/i, '') + '.lnk';
    if (found.target.startsWith(APPS_FOLDER)) {
      // Apps folder entries (Store apps included) start through Explorer, as Start does.
      const link = { target: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: found.target, description: found.name };
      if (found.exe) Object.assign(link, { icon: found.exe, iconIndex: 0 });
      if (!shell.writeShortcutLink(target, 'create', link)) throw new Error('The shortcut couldn’t be created.');
      return;
    }
    if (!shell.writeShortcutLink(target, 'create', { target: found.target })) {
      const real = shell.readShortcutLink(found.target);
      if (!shell.writeShortcutLink(target, 'create', real)) throw new Error('The shortcut couldn’t be created.');
    }
    return;
  }
  await fsp.cp(toHost(from), toHost(to), { recursive: true, errorOnExist: true, force: false });
});

handle('fs:trash', async (_e, p) => {
  await shell.trashItem(toHost(p));
});

async function volumes() {
  const out = [];
  if (IS_WIN) {
    const sysDrive = (process.env.SystemDrive || 'C:').charAt(0).toUpperCase();
    for (const L of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${L}:\\`;
      if (!fs.existsSync(root)) continue;
      const v = { name: L === sysDrive ? `Windows (${L}:)` : `Local Disk (${L}:)`, path: `/Volumes/${L}` };
      try {
        const s = await fsp.statfs(root);
        v.total = s.blocks * s.bsize;
        v.free = s.bavail * s.bsize;
      } catch {
        /* optical drives without media, etc. */
      }
      out.push(v);
    }
  } else {
    const v = { name: 'Root', path: '/Volumes/Root' };
    try {
      const s = await fsp.statfs('/');
      v.total = s.blocks * s.bsize;
      v.free = s.bavail * s.bsize;
    } catch {
      /* ignore */
    }
    out.push(v);
  }
  return out;
}
handle('fs:volumes', () => volumes());

const SKIP_DIRS = new Set(['node_modules', 'appdata', '.git', 'library', '$recycle.bin', 'windows', 'program files', 'program files (x86)']);
handle('fs:search', async (_e, query, limit) => {
  const q = String(query || '').toLowerCase().trim();
  const max = Math.min(Number(limit) || 50, 500);
  if (!q) return [];
  const out = [];
  const queue = [HOME];
  const deadline = Date.now() + 1500;
  let dirs = 0;
  while (queue.length && out.length < max && Date.now() < deadline && dirs < 5000) {
    const dir = queue.shift();
    dirs++;
    let items;
    try {
      items = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of items) {
      if (isHidden(d.name)) continue;
      const h = path.join(dir, d.name);
      if (d.isDirectory() && !SKIP_DIRS.has(d.name.toLowerCase())) queue.push(h);
      if (d.name.toLowerCase().includes(q)) {
        try {
          out.push(await entryFor(h, toMac(h), await fsp.stat(h)));
        } catch {
          /* ignore */
        }
        if (out.length >= max) break;
      }
    }
  }
  return out;
});

// ---------------------------------------------------------------- apps

// Installed apps come from the shell's Apps folder (what Start's "All apps"
// shows, Store apps included) through the native helper, with the Start Menu
// shortcuts as a fallback. The list is cached and refreshed in the background;
// the renderer gets changes through 'apps:changed'.
const APPS_FOLDER = 'shell:AppsFolder\\';
const APP_KINDS = new Set(['packaged', 'desktop', 'web', 'other']);
const START_MENUS = [
  path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
];

let appsCache = null;
let appsAt = 0;
let appsLoading = null;
let appsTimer = null;
let appsWatching = false;
let prunedIcons = false;
// The last Apps folder list and its icon sources. A later listing that fails
// (the helper timed out on a busy machine, say) keeps this rather than
// shrinking to Start Menu shortcuts, which have no Store apps.
let lastFolder = null;
let folderRetries = 0;

/**
 * An app id as it goes into "shell:AppsFolder\<aumid>". Desktop programs
 * without their own id are listed by a known-folder path
 * ("{GUID}\Vendor\app.exe"), so backslashes are allowed; quotes, control
 * characters, forward slashes, ".." steps and a leading switch character are not.
 */
function validAumid(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 1024 &&
    !/[\u0000-\u001f\u007f"/]/.test(id) &&
    !/^[\s\\-]/.test(id) &&
    !id.split('\\').some((part) => part.trim() === '..')
  );
}

/** Runs the helper once with arguments and collects what it prints. Never rejects. */
function runHelper(args, { timeout = 20_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(HELPER_EXE, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      resolve({ code: null, stdout: '', error: err });
      return;
    }
    let out = '';
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    child.on('error', (err) => {
      clearTimeout(t);
      resolve({ code: null, stdout: out, error: err });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, stdout: out, error: timedOut ? new Error('timed out') : null });
    });
  });
}

/** The last line of helper output that is a JSON object. */
function lastJson(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i]);
      if (v && typeof v === 'object') return v;
    } catch {
      /* not JSON */
    }
  }
  return null;
}

// ------------------------------------------------ app icons
//
// 256 px PNGs of Apps folder entries, made by the helper on first request and
// kept under userData/app-icons. The key names the app and its version
// (package full name) or program, so an updated app gets a fresh icon.

const ICON_DIR = path.join(app.getPath('userData'), 'app-icons');
const ICON_SIZE = 256;
let iconSources = new Map(); // key -> { aumid } or { file }
const iconUrl = (key) => `yourmac-file://app-icon/${key}.png`;
const iconKey = (...parts) => require('node:crypto').createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 24);

// What is in each drawn icon (electron/iconmeta.cjs), kept next to the PNGs so
// it is known before the icon is drawn again. It reaches the renderer in the
// icon URL's query: full-size icons, icons on their own plate, or small legacy
// icons that go on a neutral tile (src/icons/iconFit.ts).
const ICON_META_FILE = path.join(ICON_DIR, 'meta.json');
let iconMeta = null; // key -> { w, h, content, opaqueCorners }
let iconMetaSave = null;
let iconMetaNotify = null;

function loadIconMeta() {
  if (iconMeta) return iconMeta;
  iconMeta = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(ICON_META_FILE, 'utf8'));
    for (const [key, value] of Object.entries(raw || {})) {
      const m = /^[a-f0-9]{24}$/.test(key) && validMeta(value);
      if (m) iconMeta.set(key, m);
    }
  } catch {
    /* none yet */
  }
  return iconMeta;
}

function saveIconMetaSoon() {
  clearTimeout(iconMetaSave);
  iconMetaSave = setTimeout(() => {
    const tmp = `${ICON_META_FILE}.tmp`;
    fsp
      .mkdir(ICON_DIR, { recursive: true })
      .then(() => fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(loadIconMeta()))))
      .then(() => fsp.rename(tmp, ICON_META_FILE))
      .catch((err) => console.warn(`[apps] icon details not saved: ${err.message}`));
  }, 1000);
}

function setIconMeta(key, meta) {
  const m = validMeta(meta);
  if (!m) return;
  const map = loadIconMeta();
  if (JSON.stringify(map.get(key)) === JSON.stringify(m)) return;
  map.set(key, m);
  saveIconMetaSoon();
  // Icons are drawn when first shown: tell the renderer how to draw them now.
  clearTimeout(iconMetaNotify);
  iconMetaNotify = setTimeout(() => {
    if (appsCache) toRenderer('apps:changed', withIconMeta(appsCache));
  }, 300);
}

/** Measures a PNG drawn by a helper that did not report what is in it. */
function measureIconFile(key) {
  try {
    const img = nativeImage.createFromPath(path.join(ICON_DIR, `${key}.png`));
    if (img.isEmpty()) return;
    const { width, height } = img.getSize();
    setIconMeta(key, { w: width, h: height, ...analyzeAlpha(img.toBitmap(), width, height) });
  } catch {
    /* leave it on a plate */
  }
}

/** The app list as the renderer gets it: drawn icons carry what is in them. */
function withIconMeta(list) {
  const meta = loadIconMeta();
  return list.map((a) => {
    const m = typeof a.icon === 'string' && /^yourmac-file:\/\/app-icon\/([a-f0-9]{24})\.png$/.exec(a.icon);
    const info = m && meta.get(m[1]);
    return info ? { ...a, icon: `${a.icon}?${iconQuery(info)}` } : a;
  });
}

const iconWaiters = new Map(); // key -> resolvers waiting for the file
const iconQueue = new Map(); // key -> aumid, not yet handed to a helper
const iconFailed = new Set(); // keys the helper could not draw (retried after the next list refresh)
const iconSlow = new Set(); // keys the helper hung or died on once; they go last in a batch from then on
let iconProc = null;
let iconTimer = null;
let iconCrashes = 0; // batches in a row that died before answering anything

function settleIcon(key, ok) {
  if (!ok) iconFailed.add(key);
  const waiting = iconWaiters.get(key) || [];
  iconWaiters.delete(key);
  for (const resolve of waiting) resolve(ok);
}

/** Resolves true once <key>.png exists, false if the helper could not make it. */
function requestIcon(key, aumid) {
  if (!HELPER_EXE || iconFailed.has(key) || /[\t\r\n]/.test(aumid)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const waiting = iconWaiters.get(key);
    if (waiting) {
      waiting.push(resolve);
      return;
    }
    iconWaiters.set(key, [resolve]);
    iconQueue.set(key, aumid);
    scheduleIcons();
  });
}

// Requests that arrive together (Launchpad opening) go to one helper process;
// one runs at a time and the next batch starts when it exits.
function scheduleIcons() {
  if (iconProc || iconTimer || !iconQueue.size) return;
  iconTimer = setTimeout(runIconBatch, 15);
}

function runIconBatch() {
  iconTimer = null;
  if (iconProc || !iconQueue.size) return;
  const batch = [...iconQueue].sort(([a], [b]) => iconSlow.has(a) - iconSlow.has(b));
  iconQueue.clear();
  const open = new Set(batch.map(([key]) => key));
  let proc;
  try {
    proc = spawn(HELPER_EXE, ['--apps-icons', String(ICON_SIZE), ICON_DIR], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch {
    for (const key of open) settleIcon(key, false);
    return;
  }
  iconProc = proc;
  // A shell call that hangs must not hold every later icon: no output for a while ends the batch.
  let idle = null;
  let stalled = false;
  let broken = false; // the helper reported that it cannot draw any icon (no COM, no folder)
  const arm = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      stalled = true;
      proc.kill();
    }, 15_000);
  };
  arm();
  require('node:readline')
    .createInterface({ input: proc.stdout })
    .on('line', (line) => {
      arm();
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg && typeof msg.error === 'string' && typeof msg.key !== 'string') broken = true;
      if (!msg || typeof msg.key !== 'string' || !open.has(msg.key)) return;
      open.delete(msg.key);
      const ok = msg.ok === true && fs.existsSync(path.join(ICON_DIR, `${msg.key}.png`));
      if (ok) {
        const meta = metaFromHelper(msg, ICON_SIZE);
        if (meta) setIconMeta(msg.key, meta);
        else measureIconFile(msg.key);
      }
      settleIcon(msg.key, ok);
    });
  const finish = (err) => {
    if (iconProc !== proc) return;
    clearTimeout(idle);
    iconProc = null;
    const rest = [...open];
    open.clear();
    const answered = rest.length < batch.length;
    iconCrashes = answered || stalled ? 0 : iconCrashes + 1;
    if (err || broken || iconCrashes >= 3) {
      // The helper cannot run, or dies before its first answer every time: nothing would come of trying again.
      iconCrashes = 0;
      for (const key of rest) settleIcon(key, false);
    } else if (rest.length) {
      // The helper answers in input order, so the first key still open is the
      // one it hung or died on. Only that one fails; the rest go out again.
      const aumids = new Map(batch);
      iconSlow.add(rest[0]);
      settleIcon(rest[0], false);
      for (const key of rest.slice(1)) iconQueue.set(key, aumids.get(key));
    }
    scheduleIcons();
  };
  proc.on('error', finish);
  proc.on('close', () => finish(null));
  proc.stdin.on('error', () => undefined);
  proc.stdin.end(batch.map(([key, aumid]) => `${key}\t${aumid}\n`).join(''));
}

// Start Menu entries the Apps folder did not list keep Electron's file icon.
const fileIcons = new Map(); // key -> PNG buffer or null
async function fileIconPng(key, file) {
  if (fileIcons.has(key)) return fileIcons.get(key);
  let png = null;
  try {
    const img = await app.getFileIcon(file, { size: 'large' });
    png = img.isEmpty() ? null : img.toPNG();
  } catch {
    png = null;
  }
  fileIcons.set(key, png);
  return png;
}

async function serveAppIcon(url, request) {
  // Only the path names the icon; the query describes it for the renderer.
  const m = /^\/([a-f0-9]{24})\.png$/.exec(url.pathname);
  const src = m && iconSources.get(m[1]);
  if (!src) return new Response('Not found', { status: 404 });
  const key = m[1];
  const headers = { 'Cache-Control': 'max-age=31536000, immutable', 'Access-Control-Allow-Origin': DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN };
  if (src.file) {
    const png = await fileIconPng(key, src.file);
    return png ? new Response(png, { status: 200, headers: { ...headers, 'Content-Type': 'image/png' } }) : new Response('Not found', { status: 404 });
  }
  const file = path.join(ICON_DIR, `${key}.png`);
  if (!fs.existsSync(file) && !(await requestIcon(key, src.aumid))) return new Response('Not found', { status: 404 });
  // Drawn by an earlier version, before icons were described: measure it once.
  if (!loadIconMeta().has(key)) measureIconFile(key);
  return serveFile(file, request, headers);
}

/** Removes icons of apps that are no longer installed (or have since updated). */
async function pruneIcons(keep) {
  let names = [];
  try {
    names = await fsp.readdir(ICON_DIR);
  } catch {
    return;
  }
  for (const name of names) {
    const m = /^([a-f0-9]{24})\.png$/.exec(name);
    if (m && !keep.has(m[1])) await fsp.rm(path.join(ICON_DIR, name), { force: true }).catch(() => undefined);
  }
  const meta = loadIconMeta();
  const before = meta.size;
  for (const key of [...meta.keys()]) if (!keep.has(key)) meta.delete(key);
  if (meta.size !== before) saveIconMetaSoon();
}

// ------------------------------------------------ app lists

async function walk(dir, depth, found) {
  if (depth > 4) return;
  let items;
  try {
    items = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of items) {
    const h = path.join(dir, d.name);
    if (d.isDirectory()) await walk(h, depth + 1, found);
    else found.push(h);
  }
}

// Whole words only, as the helper does: "HelpDesk" or "Supportal" are apps.
const JUNK = /\b(uninstall|uninstaller|readme|read me|release notes|license|licence|documentation|help|website|web site|manual|faq|changelog)\b/i;
const DOC_TARGET = /\.(txt|rtf|pdf|htm|html|chm|url|ini|log|md)$/i;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Start Menu shortcuts (both Programs folders). Used where the Apps folder is unavailable, and to fill its gaps. */
async function listStartMenuApps(sources) {
  const files = [];
  for (const r of START_MENUS) await walk(r, 0, files);
  const found = new Map();
  for (const f of files) {
    // .url files are web links, not apps.
    if (!/\.(lnk|appref-ms)$/i.test(f)) continue;
    const name = path.basename(f).replace(/\.(lnk|appref-ms)$/i, '');
    if (!name.trim() || JUNK.test(name) || found.has(name.toLowerCase())) continue;
    let exe;
    if (/\.lnk$/i.test(f)) {
      try {
        // The program a shortcut starts, so a running window can be matched to its app.
        const link = shell.readShortcutLink(f);
        if (link.target && (DOC_TARGET.test(link.target) || /^https?:/i.test(link.target))) continue;
        if (link.target && /\.exe$/i.test(link.target)) exe = link.target;
      } catch {
        /* not a readable shortcut */
      }
    }
    const key = iconKey('file', f);
    sources.set(key, { file: f });
    found.set(name.toLowerCase(), { name, target: f, kind: 'shortcut', icon: iconUrl(key), ...(exe ? { exe } : {}) });
  }
  return [...found.values()];
}

/** The Apps folder through `yourmac-helper --apps-list`. Throws if the helper is missing or fails. */
async function listAppsFolder(sources) {
  if (!HELPER_EXE) throw new Error('the helper is missing');
  const { code, stdout, error } = await runHelper(['--apps-list'], { timeout: 20_000 });
  const msg = lastJson(stdout);
  if (error || code !== 0 || !msg || !Array.isArray(msg.apps)) {
    throw new Error((msg && msg.error) || (error && error.message) || `exit code ${code}`);
  }
  const out = [];
  for (const item of msg.apps) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || !validAumid(item.aumid)) continue;
    const target = typeof item.target === 'string' ? item.target : '';
    const key = iconKey(item.aumid, (typeof item.packageFullName === 'string' && item.packageFullName) || target);
    sources.set(key, { aumid: item.aumid });
    const a = { name: item.name, target: APPS_FOLDER + item.aumid, aumid: item.aumid, kind: APP_KINDS.has(item.kind) ? item.kind : 'other', icon: iconUrl(key) };
    if (/\.exe$/i.test(target)) a.exe = target;
    out.push(a);
  }
  return out;
}

async function listWindowsApps() {
  const folderSources = new Map();
  const fileSources = new Map();
  const [listed, startMenu] = await Promise.all([
    listAppsFolder(folderSources).catch((err) => {
      console.warn(`[apps] Apps folder unavailable, ${lastFolder ? 'keeping the last list' : 'using Start Menu shortcuts'}: ${err.message}`);
      return null;
    }),
    listStartMenuApps(fileSources).catch(() => []),
  ]);
  if (listed) lastFolder = { apps: listed, sources: folderSources };
  const folder = lastFolder && lastFolder.apps;
  const sources = new Map([...(lastFolder ? lastFolder.sources : []), ...fileSources]);
  if (!listed && !lastFolder && HELPER_EXE && folderRetries < 3) {
    // Only shortcuts so far (a cold first start can be slow): try the Apps folder again soon.
    folderRetries++;
    refreshAppsSoon(30_000 * folderRetries);
  }
  // A copy: the kept list must not collect this run's shortcuts.
  let apps = folder ? [...folder] : [];
  if (folder) {
    // Shortcuts the Apps folder already lists (same program, else same name) are left out.
    const exes = new Set(folder.filter((a) => a.exe).map((a) => a.exe.toLowerCase()));
    const names = new Set(folder.map((a) => a.name.toLowerCase()));
    for (const a of startMenu) {
      if ((a.exe && exes.has(a.exe.toLowerCase())) || names.has(a.name.toLowerCase())) continue;
      apps.push(a);
      names.add(a.name.toLowerCase());
      if (a.exe) exes.add(a.exe.toLowerCase());
    }
  } else {
    apps = startMenu;
  }
  iconSources = sources;
  iconFailed.clear();
  if (listed && !prunedIcons) {
    prunedIcons = true;
    void pruneIcons(new Set([...sources].filter(([, s]) => s.aumid).map(([k]) => k)));
  }
  return apps.sort(byName);
}

async function listLinuxApps() {
  const out = [];
  for (const dir of ['/usr/share/applications', path.join(HOME, '.local/share/applications')]) {
    let items = [];
    try {
      items = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const f of items) {
      if (!f.endsWith('.desktop')) continue;
      try {
        const text = await fsp.readFile(path.join(dir, f), 'utf8');
        if (/^NoDisplay=true/m.test(text)) continue;
        const name = /^Name=(.+)$/m.exec(text);
        if (name) out.push({ name: name[1].trim(), target: path.join(dir, f) });
      } catch {
        /* ignore */
      }
    }
  }
  return out.sort(byName);
}

/** Sends to the page that holds YourMac's state: the classic window or the shell's host page. */
function toRenderer(channel, ...args) {
  for (const w of [win, desktop && desktop.host]) if (w && !w.isDestroyed()) w.webContents.send(channel, ...args);
}

function refreshApps() {
  if (!appsLoading) {
    appsLoading = (IS_WIN ? listWindowsApps() : listLinuxApps())
      .then((list) => {
        const changed = appsCache !== null && JSON.stringify(list) !== JSON.stringify(appsCache);
        appsCache = list;
        appsAt = Date.now();
        if (changed) toRenderer('apps:changed', withIconMeta(list));
        return list;
      })
      .finally(() => {
        appsLoading = null;
      });
  }
  return appsLoading;
}

function refreshAppsSoon(ms) {
  clearTimeout(appsTimer);
  appsTimer = setTimeout(() => void refreshApps().catch((err) => console.warn(`[apps] refresh: ${err.message}`)), ms);
}

// Installing or removing a desktop program changes the Start Menu folders.
// Store apps do not, so a list older than two minutes is also refreshed on request.
function watchStartMenus() {
  if (appsWatching || !IS_WIN) return;
  appsWatching = true;
  for (const root of START_MENUS) {
    try {
      fs.watch(root, { recursive: true }, () => refreshAppsSoon(2000)).on('error', () => undefined);
    } catch {
      /* the folder may not exist */
    }
  }
}

handle('apps:list', async () => {
  watchStartMenus();
  if (!appsCache) return withIconMeta(await refreshApps());
  if (Date.now() - appsAt > 120_000) refreshAppsSoon(0);
  return withIconMeta(appsCache);
});

/** Starts an Apps folder entry: through the helper, else through Explorer. */
async function launchAumid(aumid) {
  if (HELPER_EXE) {
    const { code, stdout, error } = await runHelper(['--apps-launch', aumid], { timeout: 15_000 });
    const msg = lastJson(stdout);
    if (code === 0 && msg && msg.ok === true) return '';
    if (!error || error.message === 'timed out') {
      // File Explorer is always there: if its id did not resolve, start it directly.
      if (aumid.toLowerCase() === 'microsoft.windows.explorer') {
        spawn('explorer.exe', [], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
        return '';
      }
      throw new Error(`The application couldn’t be opened${msg && msg.error ? ` (${msg.error})` : ''}.`);
    }
    // The helper could not run at all: fall through to Explorer.
  }
  // Explorer reads commas in its command line as separators.
  if (aumid.includes(',')) throw new Error('The application couldn’t be opened.');
  spawn('explorer.exe', [APPS_FOLDER + aumid], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
  return '';
}

handle('apps:launch', async (_e, target) => {
  if (IS_WIN && target === 'shell:AppsFolder') {
    // The Apps folder itself: Windows' equivalent of /Applications.
    spawn('explorer.exe', ['shell:AppsFolder'], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
    return '';
  }
  if (IS_WIN && typeof target === 'string' && /^ms-settings:[a-z0-9-]*$/i.test(target)) {
    await shell.openExternal(target);
    return '';
  }
  if (typeof target === 'string' && target.startsWith(APPS_FOLDER)) {
    const aumid = target.slice(APPS_FOLDER.length);
    if (!IS_WIN || !validAumid(aumid)) throw new Error('The application can’t be found.');
    return launchAumid(aumid);
  }
  if (typeof target !== 'string' || !path.isAbsolute(target) || !fs.existsSync(target)) throw new Error('The application can’t be found.');
  if (!IS_WIN && target.endsWith('.desktop')) {
    const name = path.basename(target, '.desktop');
    spawn('gtk-launch', [name], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
    return '';
  }
  return shell.openPath(target);
});

// Dropping files on a Windows app's Dock tile opens them with that app, through
// `yourmac-helper --apps-open <target> <file>...` (a Store app by its id, a
// desktop program by its .exe). Only apps from the current list, and only
// files that exist.
const MAX_OPEN = 100;
handle('apps:openWith', async (_e, target, paths) => {
  if (!IS_WIN) throw new Error('Opening files with a Windows app works on Windows only.');
  if (!HELPER_EXE) throw new Error('The Windows helper is missing, so files can’t be handed to other apps.');
  const list = appsCache || (await refreshApps());
  const found = typeof target === 'string' ? list.find((a) => a.target === target) : null;
  if (!found) throw new Error('The application can’t be found.');
  if (!Array.isArray(paths) || !paths.length) throw new Error('There is nothing to open.');
  if (paths.length > MAX_OPEN) throw new Error(`Drop at most ${MAX_OPEN} items at a time.`);
  const files = paths.map((p) => {
    if (typeof p !== 'string' || !p) throw new Error('The item can’t be found.');
    const host = toHost(p);
    if (!path.isAbsolute(host) || !fs.existsSync(host)) throw new Error(`“${p.split('/').pop()}” can’t be found.`);
    return host;
  });
  let via;
  if (found.target.startsWith(APPS_FOLDER)) {
    if (!validAumid(found.target.slice(APPS_FOLDER.length))) throw new Error('The application can’t be found.');
    via = found.target;
  } else if (found.exe && path.isAbsolute(found.exe) && /\.exe$/i.test(found.exe) && fs.existsSync(found.exe)) {
    // A Start Menu shortcut: the program it starts.
    via = found.exe;
  } else {
    throw new Error(`“${found.name}” can’t open files dropped on it.`);
  }
  const { code, stdout, error } = await runHelper(['--apps-open', via, ...files], { timeout: 20_000 });
  const msg = lastJson(stdout);
  if (code === 0 && msg && msg.ok === true) return true;
  const why = (msg && typeof msg.error === 'string' && msg.error) || (error && error.message) || '';
  throw new Error(`“${found.name}” couldn’t open ${files.length === 1 ? 'the item' : 'the items'}${why ? ` (${why})` : ''}.`);
});

// "Show in File Explorer" in a Windows app's Dock menu: selects its program file.
handle('apps:reveal', (_e, exe) => {
  if (typeof exe !== 'string' || !path.isAbsolute(exe) || !/\.exe$/i.test(exe) || !fs.existsSync(exe)) throw new Error('The application can’t be found.');
  shell.showItemInFolder(exe);
  return true;
});

// ---------------------------------------------------------------- shell

handle('shell:openPath', (_e, p) => shell.openPath(toHost(p)));

handle('shell:openExternal', async (_e, url) => {
  const u = new URL(String(url));
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('Only web and mail links can be opened.');
  await shell.openExternal(u.toString());
});

handle('shell:showInExplorer', (_e, p) => {
  shell.showItemInFolder(toHost(p));
});

handle('shell:openRecycleBin', () => {
  if (IS_WIN) spawn('explorer.exe', ['shell:RecycleBinFolder'], { detached: true, stdio: 'ignore' }).unref();
});

const running = new Map();

handle('shell:run', (event, id, command, cwd) =>
  new Promise((resolve) => {
    let dir = HOME;
    try {
      const h = toHost(cwd);
      if (fs.existsSync(h)) dir = h;
    } catch {
      /* fall back to home */
    }
    const send = (chunk) => {
      if (!event.sender.isDestroyed()) event.sender.send('shell:output', id, chunk);
    };
    const child = IS_WIN
      ? spawn(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`],
          { cwd: dir, windowsHide: true },
        )
      : spawn('/bin/sh', ['-c', command], { cwd: dir });
    running.set(id, child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', send);
    child.stderr.on('data', (c) => send(`\x1b[31m${c}\x1b[0m`));
    child.on('error', (err) => {
      send(`${err.message}\n`);
      running.delete(id);
      resolve(127);
    });
    child.on('close', (code) => {
      running.delete(id);
      resolve(code == null ? 130 : code);
    });
  }),
);

handle('shell:kill', (_e, id) => {
  const child = running.get(id);
  if (!child) return;
  if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGINT');
});

// ---------------------------------------------------------------- system

async function diskInfo() {
  try {
    const s = await fsp.statfs(IS_WIN ? `${(process.env.SystemDrive || 'C:').charAt(0)}:\\` : '/');
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return undefined;
  }
}

handle('system:info', async () => ({
  platform: process.platform,
  release: os.release(),
  hostname: os.hostname(),
  userName: USER,
  cpuModel: (os.cpus()[0] && os.cpus()[0].model) || 'Unknown processor',
  cpuCount: os.cpus().length,
  totalMem: os.totalmem(),
  arch: os.arch(),
  version: app.getVersion(),
  disk: await diskInfo(),
}));

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    const t = setTimeout(() => child.kill(), timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    child.on('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited with ${code}`));
    });
  });
}

let lastCpu = os.cpus();
function cpuLoad() {
  const now = os.cpus();
  let idle = 0;
  let total = 0;
  now.forEach((c, i) => {
    const p = lastCpu[i] || c;
    for (const k of Object.keys(c.times)) total += c.times[k] - p.times[k];
    idle += c.times.idle - p.times.idle;
  });
  lastCpu = now;
  return total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0;
}

let prevProc = new Map();
let prevAt = 0;
let inflight = null;

async function processes() {
  if (IS_WIN) {
    const json = await run('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-Process | Select-Object Id,ProcessName,CPU,WorkingSet64,@{n='T';e={$_.Threads.Count}} | ConvertTo-Json -Compress",
    ]);
    const list = JSON.parse(json || '[]');
    const now = Date.now();
    const dt = prevAt ? (now - prevAt) / 1000 : 0;
    const next = new Map();
    const out = (Array.isArray(list) ? list : [list]).map((p) => {
      const cpuSec = Number(p.CPU) || 0;
      next.set(p.Id, cpuSec);
      const before = prevProc.get(p.Id);
      return {
        pid: p.Id,
        name: p.ProcessName,
        cpu: dt && before !== undefined ? Math.max(0, ((cpuSec - before) / dt) * 100) : 0,
        memory: Number(p.WorkingSet64) || 0,
        threads: p.T,
      };
    });
    prevProc = next;
    prevAt = now;
    return out;
  }
  const text = await run('ps', ['-eo', 'pid=,pcpu=,rss=,nlwp=,comm=']);
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [pid, cpu, rss, threads, ...name] = line.trim().split(/\s+/);
      return { pid: Number(pid), cpu: Number(cpu), memory: Number(rss) * 1024, threads: Number(threads), name: name.join(' ') };
    });
}

handle('system:metrics', async () => {
  if (!inflight) inflight = processes().finally(() => (inflight = null));
  const procs = await inflight;
  return { cpu: cpuLoad(), memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem(), processes: procs };
});

handle('system:endProcess', (_e, pid) => {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 4 || n === process.pid) return false;
  try {
    process.kill(n);
    return true;
  } catch {
    return false;
  }
});

// Brightness changes arrive on every slider move; run at most one at a time.
let brightnessWanted = null;
let brightnessBusy = false;
async function applyBrightness() {
  if (brightnessBusy || brightnessWanted === null) return true;
  brightnessBusy = true;
  const v = brightnessWanted;
  brightnessWanted = null;
  let ok = false;
  try {
    await run('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{Timeout=1;Brightness=${v}}) | Out-Null`,
    ]);
    ok = true;
  } catch {
    ok = false; // External monitors don't support this.
  }
  brightnessBusy = false;
  if (brightnessWanted !== null) void applyBrightness();
  return ok;
}
handle('system:setBrightness', (_e, value) => {
  if (!IS_WIN) return false;
  brightnessWanted = Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
  return applyBrightness();
});

const SETTINGS_PAGES = {
  network: 'network',
  wifi: 'network-wifi',
  bluetooth: 'bluetooth',
  notifications: 'notifications',
  sound: 'sound',
  focus: 'quiethours',
  general: 'about',
  appearance: 'colors',
  accessibility: 'easeofaccess',
  displays: 'display',
  wallpaper: 'personalization-background',
  battery: 'batterysaver',
  lockscreen: 'lockscreen',
  users: 'yourinfo',
  keyboard: 'typing',
  camera: 'privacy-webcam',
  storage: 'storagesense',
};
handle('system:openSettings', async (_e, page) => {
  const target = SETTINGS_PAGES[page];
  if (IS_WIN && target) await shell.openExternal(`ms-settings:${target}`);
});

// YourMac's Light/Dark choice for its own native windows: Electron gives each
// window Windows' dark title bar and acrylic tint from nativeTheme. 'auto'
// follows Windows ('system'), which is also what prefers-color-scheme reads, so
// YourMac never sets the value it follows.
handle('system:appearance', (_e, mode) => {
  if (mode !== 'light' && mode !== 'dark' && mode !== 'auto') throw new Error('appearance must be light, dark or auto');
  nativeTheme.themeSource = mode === 'auto' ? 'system' : mode;
  return true;
});

/** One string value from the registry (the default value without a name), or null. */
async function regValue(key, name) {
  try {
    const out = await run('reg.exe', ['query', key, ...(name ? ['/v', name] : ['/ve'])], 5000);
    // Matched by type rather than by name: reg prints "(Default)" in the system language.
    const m = /[ \t]REG_(EXPAND_)?SZ[ \t]+(.*)$/m.exec(out);
    if (!m) return null;
    const v = m[2].trim();
    return m[1] ? v.replace(/%([^%]+)%/g, (all, n) => process.env[n] ?? all) : v;
  } catch {
    return null;
  }
}

/** The program a shell "open" command starts: `"C:\...\app.exe" --args %1` -> C:\...\app.exe. */
function exeOfCommand(command) {
  if (!command) return null;
  const m = /^\s*"([^"]+)"/.exec(command) || /^\s*(.+?\.exe)\b/i.exec(command);
  return m && /\.exe$/i.test(m[1]) ? m[1] : null;
}

// The browser Windows opens https links with, so Finder-style "open in the
// browser" goes to the person's own. The renderer matches it to an installed app.
handle('system:defaultBrowser', async () => {
  if (!IS_WIN) return null;
  const assoc = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https';
  // Newer Windows 11 builds may keep the choice under UserChoiceLatest instead.
  const progId = (await regValue(`${assoc}\\UserChoice`, 'ProgId')) || (await regValue(`${assoc}\\UserChoiceLatest`, 'ProgId'));
  if (!progId || !/^[\w.-]+$/.test(progId)) return null;
  const [command, aumid] = await Promise.all([regValue(`HKCR\\${progId}\\shell\\open\\command`), regValue(`HKCR\\${progId}\\Application`, 'AppUserModelId')]);
  return { progId, exe: exeOfCommand(command), aumid: aumid || null };
});

// ---------------------------------------------------------------- window

let win = null;

handle('window:quit', () => app.quit());
handle('window:capture', async () => (await win.webContents.capturePage()).toDataURL());
handle('window:setKiosk', (_e, on) => win && win.setKiosk(!!on));
// Pastes into the focused window, which in shell mode is not the host page.
handle('window:paste', (event) => (BrowserWindow.getFocusedWindow() || { webContents: event.sender }).webContents.paste());

/** Turn shell mode on or off. Takes effect after YourMac restarts itself. */
handle('desktop:setMode', (_e, mode) => {
  const enabled = mode === 'shell';
  fs.mkdirSync(path.dirname(SHELL_PREF), { recursive: true });
  fs.writeFileSync(SHELL_PREF, JSON.stringify({ enabled, seen: true }));
  if (enabled === (MODE === 'shell')) return false;
  if (enabled && !SHELL_AVAILABLE) throw new Error('Shell mode needs the Windows helper, which is missing from this build.');
  setTimeout(() => {
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--classic') });
    app.quit();
  }, 200);
  return true;
});
handle('desktop:seen', () => {
  fs.mkdirSync(path.dirname(SHELL_PREF), { recursive: true });
  fs.writeFileSync(SHELL_PREF, JSON.stringify({ ...shellPref(), seen: true }));
  return true;
});

// Open at sign-in: a per-user Run entry named "YourMac", which the uninstaller
// removes. Only the installed app registers itself: a dev build or the portable
// zip (no uninstaller next to it, so nothing would remove the entry) answers null.
const LOGIN_ITEM = { path: process.execPath, args: ['--autostart'], name: 'YourMac' };
const installed = () =>
  app.isPackaged && IS_WIN && fs.existsSync(path.join(path.dirname(process.execPath), `Uninstall ${app.getName()}.exe`));
handle('desktop:autostart', (_e, on) => {
  if (!installed()) return null;
  if (typeof on === 'boolean') app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: on });
  // openAtLogin looks for a value named after the AppUserModelID, not LOGIN_ITEM.name;
  // launchItems lists each Run value with its name and whether Windows has it enabled.
  const { launchItems = [] } = app.getLoginItemSettings({ path: LOGIN_ITEM.path, args: LOGIN_ITEM.args });
  return launchItems.some((i) => i.name === LOGIN_ITEM.name && i.scope === 'user' && i.enabled);
});

// ---------------------------------------------------------------- protocols

const MIME = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  weba: 'audio/webm',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
};
const mimeOf = (p) => MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';

/** Serve a file with Range support so audio and video can seek. */
async function serveFile(host, request, extraHeaders = {}) {
  let st;
  try {
    st = await fsp.stat(host);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!st.isFile()) return new Response('Not a file', { status: 404 });
  const headers = { 'Content-Type': mimeOf(host), 'Accept-Ranges': 'bytes', ...extraHeaders };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    headers['Content-Length'] = String(end - start + 1);
    return new Response(Readable.toWeb(fs.createReadStream(host, { start, end })), { status: 206, headers });
  }
  headers['Content-Length'] = String(st.size);
  return new Response(Readable.toWeb(fs.createReadStream(host)), { status: 200, headers });
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: yourmac-file: https: http:",
  "media-src 'self' data: blob: yourmac-file: mediastream:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: yourmac-file:",
  "frame-src 'self' blob: data: yourmac-file:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function registerProtocols() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
    const extra = file.endsWith('.html') ? { 'Content-Security-Policy': CSP } : {};
    return serveFile(file, request, extra);
  });
  protocol.handle('yourmac-file', (request) => {
    const url = new URL(request.url);
    if (url.host === 'app-icon') return serveAppIcon(url, request);
    // Custom icons and pack icons (electron/icons.cjs), before the generic file branch below.
    if (url.host === 'custom-icon' || url.host === 'pack-icon') return icons ? icons.serve(url, request) : new Response('Not found', { status: 404 });
    const macPath = url.pathname.split('/').map(decodeURIComponent).join('/');
    let host;
    try {
      host = toHost(macPath);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    return serveFile(host, request, { 'Access-Control-Allow-Origin': DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN });
  });
}

// ---------------------------------------------------------------- security

app.on('web-contents-created', (_e, contents) => {
  // <webview> guests (the Browser app) never get a preload or Node.
  contents.on('will-attach-webview', (event, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    params.partition = 'persist:browser';
    if (!/^(https?:|about:blank|yourmac-file:)/.test(params.src || 'about:blank')) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (contents.getType() === 'webview') {
      // Pop-ups open in the same tab.
      if (/^https?:/.test(url)) void contents.loadURL(url);
    } else if (/^https?:/.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  if (contents.getType() === 'window') {
    contents.on('will-navigate', (event, url) => {
      if (!(url.startsWith(APP_ORIGIN) || (DEV_URL && url.startsWith(DEV_URL)))) event.preventDefault();
    });
  }
});

function setPermissions() {
  const appSession = session.defaultSession;
  const allowed = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications']);
  appSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const origin = details.requestingUrl || wc.getURL();
    const ours = origin.startsWith(APP_ORIGIN) || (DEV_URL && origin.startsWith(DEV_URL));
    if (permission === 'media') return cb(ours && !(details.mediaTypes || []).includes('audio'));
    cb(ours && allowed.has(permission));
  });
  // Sites in the Browser app: no camera, microphone, location or notifications.
  const browserSession = session.fromPartition('persist:browser');
  browserSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen' || permission === 'clipboard-sanitized-write'));
  // Chromium's spellchecker downloads its dictionaries from a Google CDN on
  // Windows and Linux. YourMac makes no calls home, so it stays off.
  appSession.setSpellCheckerEnabled(false);
  browserSession.setSpellCheckerEnabled(false);
}

// ---------------------------------------------------------------- lifecycle

function createWindow() {
  const kiosk = process.argv.includes('--kiosk');
  win = new BrowserWindow({
    fullscreen: !DEV_URL || process.argv.includes('--fullscreen'),
    width: 1440,
    height: 900,
    kiosk,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    title: 'YourMac',
    // The packaged .exe carries its own icon; this is for unpackaged runs.
    icon: fs.existsSync(path.join(__dirname, '..', 'build', 'icon.png')) ? path.join(__dirname, '..', 'build', 'icon.png') : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('before-input-event', (event, input) => {
    // Developer tools in unpackaged builds only.
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  void win.loadURL(DEV_URL || `${APP_ORIGIN}/index.html`);
  win.on('closed', () => {
    win = null;
  });
}

// ---------------------------------------------------------------- custom icons and packs
//
// Your own app icons and your own icon and pointer packs (electron/icons.cjs,
// electron/packs.cjs, docs/packs.md).

let shellHelper = null; // the shell-mode helper, once startDesktop has made it
let icons = null;
function startIcons() {
  try {
    icons = createIcons(iconsOptions());
  } catch (err) {
    // Without them every app keeps its own icon; nothing else depends on this.
    console.error(`[icons] not started: ${(err && err.stack) || err}`);
  }
}
function iconsOptions() {
  return {
    app,
    handle,
    ipcMain,
    trustedSender,
    dialog,
    clipboard: require('electron').clipboard,
    shell,
    BrowserWindow,
    session,
    toRenderer,
    toHost,
    serveFile,
    allowOrigin: () => (DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN),
    // Windows test-loads a pointer pack's files through the helper while it runs; without it they stay unverified.
    helperCall: (cmd, args, timeout) => (shellHelper && shellHelper.proc ? shellHelper.call(cmd, args, timeout) : null),
    log: (m) => console.log(`[icons] ${m}`),
  };
}

function startDesktop() {
  desktop = createDesktop({
    handle,
    appUrl: DEV_URL || `${APP_ORIGIN}/index.html`,
    preload: path.join(__dirname, 'preload.cjs'),
    helper: (shellHelper = HELPER_EXE ? new Helper(HELPER_EXE) : null),
    devTools: !app.isPackaged,
    log: (m) => console.log(`[desktop] ${m}`),
  });
  desktop.start().then(
    (host) => {
      if (process.env.YOURMAC_DEVTOOLS === '1') host.webContents.openDevTools({ mode: 'detach' });
    },
    (err) => {
      // Nothing of the desktop is on screen. Put Windows back and open as a window instead.
      console.error(`[desktop] could not start: ${(err && err.stack) || err}`);
      void desktop
        .stop()
        .catch(() => undefined)
        .finally(() => {
          dialog.showErrorBox('YourMac', `YourMac could not start as your desktop (${err && err.message}). It will open as a window instead.`);
          app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--classic'), '--classic'] });
          app.exit(1);
        });
    },
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (desktop) desktop.emit({ type: 'second-instance' });
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    nativeTheme.themeSource = 'system';
    startIcons();
    registerProtocols();
    setPermissions();
    if (MODE === 'shell') startDesktop();
    else createWindow();
  });
  // Restore the taskbar and screen space before leaving, whatever the reason.
  let restored = false;
  app.on('before-quit', (e) => {
    if (!desktop || restored) return;
    e.preventDefault();
    restored = true;
    void desktop.stop().finally(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}
