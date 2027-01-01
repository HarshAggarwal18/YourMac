/*
 * YourMac desktop shell for Windows (also runs on Linux for development).
 *
 * It shows the web desktop full screen in a frameless window and gives it a
 * small, explicit API (see electron/preload.cjs and src/system/native.ts):
 * real files, Windows apps from the Start Menu, a PowerShell-backed Terminal,
 * process and memory figures, brightness, and screenshots of its own window.
 *
 * YourMac paths look like a Mac's. They map to the host like this:
 *   /Users/<you>/...   <->  your home folder (C:\Users\<you>\...)
 *   /Volumes/C/...     <->  C:\...   (one entry per drive letter)
 *   /Volumes/Root/...  <->  /...     (Linux and macOS hosts)
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, protocol, session, Menu, nativeTheme } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { createPathMap } = require('./paths.cjs');
const { Helper, helperPath } = require('./helper.cjs');
const { createDesktop } = require('./desktop.cjs');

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

let appsCache = null;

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

const JUNK = /uninstall|readme|read me|help|website|documentation|manual|release notes|license|support|faq|changelog|\bweb site\b/i;

async function listWindowsApps() {
  const roots = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const files = [];
  for (const r of roots) await walk(r, 0, files);
  const byName = new Map();
  for (const f of files) {
    if (!/\.(lnk|url|appref-ms)$/i.test(f)) continue;
    const name = path.basename(f).replace(/\.(lnk|url|appref-ms)$/i, '');
    if (JUNK.test(name) || byName.has(name.toLowerCase())) continue;
    byName.set(name.toLowerCase(), { name, target: f });
  }
  const apps = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
  for (const a of apps) {
    a.icon = await iconFor(a.target);
    // The program a shortcut starts, so a running window can be matched to its app.
    if (/\.lnk$/i.test(a.target)) {
      try {
        const link = shell.readShortcutLink(a.target);
        if (link.target) a.exe = link.target;
      } catch {
        /* not a readable shortcut */
      }
    }
  }
  return apps;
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
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}

handle('apps:list', async () => {
  appsCache = IS_WIN ? await listWindowsApps() : await listLinuxApps();
  return appsCache;
});

handle('apps:launch', async (_e, target) => {
  if (typeof target !== 'string' || !path.isAbsolute(target) || !fs.existsSync(target)) throw new Error('The application can’t be found.');
  if (!IS_WIN && target.endsWith('.desktop')) {
    const name = path.basename(target, '.desktop');
    spawn('gtk-launch', [name], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
    return '';
  }
  return shell.openPath(target);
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

function startDesktop() {
  desktop = createDesktop({
    handle,
    appUrl: DEV_URL || `${APP_ORIGIN}/index.html`,
    preload: path.join(__dirname, 'preload.cjs'),
    helper: HELPER_EXE ? new Helper(HELPER_EXE) : null,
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
