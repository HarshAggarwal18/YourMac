'use strict';
/**
 * Custom icons and packs, the Electron side (docs/packs.md).
 *
 * - Your own icon for an app ("Change Icon…", paste, drag a picture onto Get
 *   Info): every picture is decoded in a hidden, sandboxed converter window
 *   with its own in-memory session, no preload and no network, then stored as
 *   a 512 px PNG named by its sha1 under
 *     Windows:   %LOCALAPPDATA%\YourMac\CustomIcons\
 *     elsewhere: <userData>/CustomIcons/
 *   next to index.json (which icon each app uses, pack priority), meta.json
 *   (what is in each picture) and history.jsonl (each change, written first).
 * - Packs: import, list, remove and export (electron/packs.cjs).
 * - Serving: yourmac-file://custom-icon/<sha1>.png and
 *   yourmac-file://pack-icon/<pack id>/<sha1>.png. URLs are only ever built
 *   from hashes and ids (src/icons/custom/urls.ts), so no icon can be remote.
 *
 * The main process never decodes an untrusted picture itself: it reads headers
 * and containers in pure JS with limits (electron/icons-core.cjs) and checks
 * the PNG the converter returns. Nothing here changes Windows: Windows' own
 * icons (title bars, Start, File Explorer) stay as they are.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const core = require('./icons-core.cjs');
const { createPacks } = require('./packs.cjs');
const { ALPHA_VISIBLE, CORNER, CORNER_OPAQUE, iconQuery, validMeta } = require('./iconmeta.cjs');

const INDEX_VERSION = 1;
const HISTORY_MAX = 500;
const CONVERT_TIMEOUT = 15_000;
const CONVERTER_IDLE = 30_000;
const CHUNK = 1024 * 1024; // base64 characters per executeJavaScript call
const RULES = { visible: ALPHA_VISIBLE, corner: CORNER, opaque: CORNER_OPAQUE };
const PICK_FILTER = [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'ico', 'icns', 'gif', 'bmp'] }];
const CLIPBOARD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml'];

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

/** Where custom icons and packs live: %LOCALAPPDATA%\YourMac\… on Windows, userData elsewhere. */
function iconRoots(app) {
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'YourMac') : app.getPath('userData');
  return { customIcons: path.join(base, 'CustomIcons'), packs: path.join(base, 'Packs') };
}

async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

// ------------------------------------------------------------------ converter

/**
 * The hidden converter window. Created on first use, one picture at a time,
 * 15 s each; destroyed after 30 s idle, on a crash or a timeout.
 */
function createConverter({ app, BrowserWindow, session, log }) {
  const PARTITION = 'yourmac-icon-convert'; // no "persist:": an in-memory session
  let win = null;
  let ready = null;
  let idle = null;
  let queue = Promise.resolve();
  let sessionReady = false;

  const destroy = () => {
    clearTimeout(idle);
    const w = win;
    win = null;
    ready = null;
    if (w && !w.isDestroyed()) w.destroy();
  };

  // The converter must not keep YourMac running once every real window has closed.
  app.on('browser-window-created', (_e, w) => {
    w.once('closed', () => {
      if (win && BrowserWindow.getAllWindows().every((x) => x === win || x.isDestroyed())) destroy();
    });
  });
  app.on('before-quit', destroy);

  function prepareSession() {
    if (sessionReady) return;
    const ses = session.fromPartition(PARTITION);
    // Only the picture itself: blob:, data: and about:. An SVG cannot load anything else.
    ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !/^(blob|data|about):/i.test(details.url) }));
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setSpellCheckerEnabled(false);
    sessionReady = true;
  }

  function open() {
    if (ready) return ready;
    ready = (async () => {
      prepareSession();
      const raster = await import('./icon-raster.mjs');
      win = new BrowserWindow({
        show: false,
        width: 64,
        height: 64,
        skipTaskbar: true,
        focusable: false,
        title: 'YourMac icon converter',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: PARTITION,
          javascript: true,
          images: true,
          webgl: false,
          plugins: false,
          spellcheck: false,
          devTools: false,
          backgroundThrottling: false,
        },
      });
      const wc = win.webContents;
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.on('render-process-gone', (_e, d) => {
        log(`converter gone: ${d && d.reason}`);
        destroy();
      });
      await win.loadURL('about:blank');
      await wc.executeJavaScript(`window.__analyzeRgba = ${raster.analyzeRgba.toString()}; window.__convert = ${raster.convertInPage.toString()}; window.__chunks = []; true`);
      return win;
    })().catch((err) => {
      destroy();
      throw err;
    });
    return ready;
  }

  async function runOne(bytes, mime) {
    const w = await open();
    const wc = w.webContents;
    const b64 = bytes.toString('base64');
    let timer;
    const timeout = new Promise((_r, reject) => {
      timer = setTimeout(() => {
        destroy();
        reject(new Error('The picture took too long to read.'));
      }, CONVERT_TIMEOUT);
    });
    const work = (async () => {
      await wc.executeJavaScript('window.__chunks = []; true');
      for (let i = 0; i < b64.length; i += CHUNK) await wc.executeJavaScript(`window.__chunks.push(${JSON.stringify(b64.slice(i, i + CHUNK))}); true`);
      return wc.executeJavaScript(
        `(() => { const b = window.__chunks.join(''); window.__chunks = []; return window.__convert(b, ${JSON.stringify(mime)}, ${core.LIMITS.outSize}, ${JSON.stringify(RULES)}); })()`,
      );
    })();
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Decodes a picture in the sandbox: { png: Buffer, meta: {w,h,content,opaqueCorners}, srcW, srcH }. Throws a readable error. */
  function convertPrepared(bytes, mime) {
    const job = queue.then(async () => {
      clearTimeout(idle);
      try {
        const res = await runOne(bytes, mime);
        if (!res || res.ok !== true || typeof res.png !== 'string') throw new Error('The picture couldn’t be read. It may be damaged, or in a format YourMac can’t use.');
        const png = Buffer.from(res.png, 'base64');
        if (!core.checkOutputPng(png)) throw new Error('The picture couldn’t be converted.');
        const meta = validMeta({ w: core.LIMITS.outSize, h: core.LIMITS.outSize, ...(res.meta || {}) });
        if (!meta) throw new Error('The picture couldn’t be converted.');
        if (!meta.content) throw new Error('The picture is empty: every pixel of it is transparent.');
        return { png, meta, srcW: Number(res.srcW) || 0, srcH: Number(res.srcH) || 0 };
      } finally {
        clearTimeout(idle);
        idle = setTimeout(destroy, CONVERTER_IDLE);
      }
    });
    queue = job.catch(() => undefined);
    return job;
  }

  /** Checks and converts any picture file's bytes. */
  async function convert(buf) {
    const prepared = core.prepareImage(buf);
    const out = await convertPrepared(prepared.bytes, prepared.mime);
    if (prepared.warning) out.warning = prepared.warning;
    return out;
  }

  return { convert, destroy };
}

// ------------------------------------------------------------------ icons

/**
 * createIcons({ app, handle, ipcMain, trustedSender, dialog, clipboard, shell, BrowserWindow, session,
 *               toRenderer, toHost, serveFile, allowOrigin, helperCall, log })
 * Registers the icons:* and packs:* handlers. Returns { serve(url, request), snapshot() }.
 */
function createIcons(opts) {
  const { app, handle, ipcMain, trustedSender, dialog, clipboard, shell, BrowserWindow, session, toRenderer, toHost, serveFile, allowOrigin, helperCall } = opts;
  const log = opts.log || ((m) => console.log(`[icons] ${m}`));
  const roots = opts.roots || iconRoots(app);
  const CUSTOM = roots.customIcons;
  const INDEX = path.join(CUSTOM, 'index.json');
  const META = path.join(CUSTOM, 'meta.json');
  const HISTORY = path.join(CUSTOM, 'history.jsonl');

  const converter = createConverter({ app, BrowserWindow, session, log });

  // ---------------------------------------------------------------- index

  let readOnly = false; // an index from a newer YourMac: read nothing, write nothing
  let index = { version: INDEX_VERSION, overrides: {}, packOrder: [], packsDisabled: [] };
  let meta = {};
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    if (raw && raw.version > INDEX_VERSION) {
      readOnly = true;
      log('CustomIcons/index.json was written by a newer YourMac; custom icons are off until it is updated.');
    } else if (raw && typeof raw === 'object') {
      const overrides = {};
      for (const [k, v] of Object.entries(raw.overrides || {})) {
        if (!core.validOverrideKey(k) || !v || typeof v !== 'object') continue;
        const label = typeof v.label === 'string' ? v.label.slice(0, 200) : undefined;
        const at = Number.isFinite(v.at) ? v.at : 0;
        if (v.default === true) overrides[k] = { default: true, label, at };
        else if (typeof v.h === 'string' && core.HASH40.test(v.h)) overrides[k] = { h: v.h, label, at };
      }
      const ids = (list) => (Array.isArray(list) ? list.filter(core.validPackId) : []);
      index = { version: INDEX_VERSION, overrides, packOrder: ids(raw.packOrder), packsDisabled: ids(raw.packsDisabled) };
    }
  } catch {
    /* none yet */
  }
  try {
    const raw = JSON.parse(fs.readFileSync(META, 'utf8'));
    for (const [h, m] of Object.entries(raw || {})) {
      const v = core.HASH40.test(h) && validMeta(m);
      if (v) meta[h] = v;
    }
  } catch {
    /* none yet */
  }

  const guard = () => {
    if (readOnly) throw new Error('Your custom icons were saved by a newer version of YourMac. Update YourMac to change them.');
  };
  const saveIndex = () => writeAtomic(INDEX, JSON.stringify(index, null, 1));
  const saveMeta = () => writeAtomic(META, JSON.stringify(meta));

  /** One line per change, written before the change itself, so a lost or wrong change can be traced and undone. */
  async function logChange(entry) {
    await fsp.mkdir(CUSTOM, { recursive: true });
    await fsp.appendFile(HISTORY, `${JSON.stringify({ ...entry, at: Date.now() })}\n`);
    try {
      const lines = (await fsp.readFile(HISTORY, 'utf8')).split('\n').filter(Boolean);
      if (lines.length > HISTORY_MAX + 100) await writeAtomic(HISTORY, `${lines.slice(-HISTORY_MAX).join('\n')}\n`);
    } catch {
      /* the history is a record, not a requirement */
    }
  }

  // ---------------------------------------------------------------- packs

  let packState = []; // loaded packs (electron/packs.cjs load())
  const packs = createPacks({
    root: roots.packs,
    convert: (buf) => converter.convert(buf),
    helperCall: (cmd, args, timeout) => (helperCall ? helperCall(cmd, args, timeout) : null),
    onProgress: (p) => toRenderer('packs:progress', p),
    onChanged: () => undefined,
    log,
  });
  const reloadPacks = () => {
    packState = packs.loadAllSync();
  };
  reloadPacks();

  /** Packs with icons, in priority order: the order the person chose, then new ones by import date (newest first). */
  function orderedIconPacks() {
    const withIcons = packState.filter((p) => p.manifest.icons && Array.isArray(p.manifest.icons.entries));
    const rank = new Map(index.packOrder.map((id, i) => [id, i]));
    return withIcons.sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : -1;
      const rb = rank.has(b.id) ? rank.get(b.id) : -1;
      if (ra !== rb) return ra === -1 ? -1 : rb === -1 ? 1 : ra - rb;
      return (b.info.importedAt || 0) - (a.info.importedAt || 0);
    });
  }

  // ---------------------------------------------------------------- snapshot

  function snapshot() {
    const overrides = {};
    for (const [k, v] of Object.entries(index.overrides)) {
      if (v.default) overrides[k] = { default: true, label: v.label, at: v.at };
      else if (meta[v.h]) overrides[k] = { h: v.h, m: iconQuery(meta[v.h]), label: v.label, at: v.at };
    }
    const disabled = new Set(index.packsDisabled);
    const list = readOnly
      ? []
      : orderedIconPacks().map((p) => {
          const s = packs.summary(p);
          return {
            id: p.id,
            name: s.name,
            author: s.author,
            license: s.license,
            looks: p.manifest.icons.looks === 'follow' ? 'follow' : 'keep',
            enabled: !disabled.has(p.id),
            importedAt: s.importedAt,
            entries: packs.iconEntries(p),
          };
        });
    return { version: 1, overrides: readOnly ? {} : overrides, packs: list, readOnly };
  }

  const changed = () => {
    const snap = snapshot();
    toRenderer('icons:changed', snap);
    return snap;
  };

  // ---------------------------------------------------------------- custom icons

  async function importBytes(buf) {
    guard();
    if (Object.keys(meta).length > core.LIMITS.maxOverrides * 2) throw new Error('You have too many custom icons. Remove some first.');
    const r = await converter.convert(buf);
    const h = sha1(r.png);
    const file = path.join(CUSTOM, `${h}.png`);
    if (!fs.existsSync(file)) await writeAtomic(file, r.png);
    meta[h] = r.meta;
    await saveMeta();
    const out = { h, m: iconQuery(r.meta), srcW: r.srcW, srcH: r.srcH };
    if (r.warning) out.warning = r.warning;
    return out;
  }

  async function readPicked(file) {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('That isn’t a file.');
    if (st.size > core.LIMITS.containerBytes) throw new Error('The picture is larger than 16 MB.');
    return fsp.readFile(file);
  }

  const parentWindow = () => BrowserWindow.getFocusedWindow() || undefined;
  const showOpen = (options) => {
    const parent = parentWindow();
    return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
  };
  const showSave = (options) => {
    const parent = parentWindow();
    return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
  };

  ipcMain.on('icons:initial', (event) => {
    try {
      event.returnValue = trustedSender(event) ? snapshot() : null;
    } catch {
      event.returnValue = null;
    }
  });

  handle('icons:state', () => snapshot());

  handle('icons:importImage', async (_e, req) => {
    if (!req || typeof req !== 'object') throw new Error('Nothing to import.');
    const hasBytes = req.bytes !== undefined;
    const hasPath = req.path !== undefined;
    if (hasBytes === hasPath) throw new Error('Nothing to import.');
    if (hasBytes) {
      if (!ArrayBuffer.isView(req.bytes) || req.bytes.byteLength > core.LIMITS.containerBytes) throw new Error('The picture is larger than 16 MB.');
      return importBytes(Buffer.from(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength));
    }
    // A YourMac path (a file dropped from File Explorer, or one from Finder).
    if (typeof req.path !== 'string' || !req.path.startsWith('/')) throw new Error('That file can’t be used.');
    return importBytes(await readPicked(toHost(req.path)));
  });

  handle('icons:pickImage', async () => {
    guard();
    const r = await showOpen({ title: 'Choose an Icon', properties: ['openFile'], filters: PICK_FILTER });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return null;
    return importBytes(await readPicked(r.filePaths[0]));
  });

  handle('icons:fromClipboard', async () => {
    guard();
    let items = [];
    try {
      items = await clipboard.read();
    } catch {
      items = [];
    }
    for (const item of items || []) {
      const type = CLIPBOARD_TYPES.find((t) => (item.types || []).includes(t));
      if (!type) continue;
      const blob = await item.getType(type);
      if (!blob || typeof blob.arrayBuffer !== 'function') continue;
      if (blob.size > core.LIMITS.containerBytes) throw new Error('The picture on the clipboard is larger than 16 MB.');
      return importBytes(Buffer.from(await blob.arrayBuffer()));
    }
    return null;
  });

  handle('icons:setOverride', async (_e, key, value, label) => {
    guard();
    if (!core.validOverrideKey(key)) throw new Error('That app can’t have a custom icon.');
    const clean = typeof label === 'string' ? label.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) : undefined;
    let next;
    if (value === null) next = undefined;
    else if (value === 'default') next = { default: true, label: clean, at: Date.now() };
    else if (typeof value === 'string' && core.HASH40.test(value) && meta[value] && fs.existsSync(path.join(CUSTOM, `${value}.png`))) next = { h: value, label: clean, at: Date.now() };
    else throw new Error('That icon isn’t available any more. Choose it again.');
    if (next && !index.overrides[key] && Object.keys(index.overrides).length >= core.LIMITS.maxOverrides) throw new Error('You have too many custom icons. Remove some first.');
    const before = index.overrides[key];
    await logChange({ key, from: before ? (before.default ? 'default' : before.h) : null, to: next ? (next.default ? 'default' : next.h) : null });
    const overrides = { ...index.overrides };
    if (next) overrides[key] = next;
    else delete overrides[key];
    index = { ...index, overrides };
    await saveIndex();
    return changed();
  });

  handle('icons:setPackOrder', async (_e, ids) => {
    guard();
    const installed = orderedIconPacks().map((p) => p.id);
    if (!Array.isArray(ids) || ids.length !== installed.length || new Set(ids).size !== ids.length || !ids.every((id) => installed.includes(id))) throw new Error('The pack order doesn’t match the installed packs.');
    index = { ...index, packOrder: [...ids] };
    await saveIndex();
    return changed();
  });

  handle('icons:setPackEnabled', async (_e, id, on) => {
    guard();
    if (!core.validPackId(id) || !packState.some((p) => p.id === id)) throw new Error('That pack isn’t installed.');
    const disabled = new Set(index.packsDisabled);
    if (on) disabled.delete(id);
    else disabled.add(id);
    index = { ...index, packsDisabled: [...disabled] };
    await saveIndex();
    return changed();
  });

  const trash = (p) => shell.trashItem(p);

  /** Removes every custom icon (and, for Erase All, every pack). Custom icon files go to the Recycle Bin. */
  handle('icons:reset', async (_e, req) => {
    const withPacks = !!(req && req.packs);
    if (!readOnly) await logChange({ key: '*', from: 'all', to: null });
    if (fs.existsSync(CUSTOM)) {
      try {
        await trash(CUSTOM);
      } catch {
        await fsp.rm(CUSTOM, { recursive: true, force: true });
      }
    }
    readOnly = false;
    meta = {};
    index = { version: INDEX_VERSION, overrides: {}, packOrder: withPacks ? [] : index.packOrder, packsDisabled: withPacks ? [] : index.packsDisabled };
    if (withPacks) await packs.removeAll(trash);
    else await saveIndex();
    reloadPacks();
    toRenderer('packs:changed');
    return changed();
  });

  // ---------------------------------------------------------------- packs IPC (docs/packs.md)

  handle('packs:list', () => packs.list());

  handle('packs:import', async (_e, req) => {
    const kind = req && req.kind;
    if (kind !== 'folder' && kind !== 'zip') throw new Error('Choose a folder or a zip file.');
    if (readOnly) return { ok: false, error: 'Your icon settings were saved by a newer version of YourMac. Update YourMac to import packs.' };
    const r = await showOpen(
      kind === 'folder'
        ? { title: 'Choose a Pack Folder', properties: ['openDirectory'] }
        : { title: 'Choose a Pack', properties: ['openFile'], filters: [{ name: 'Zip archives', extensions: ['zip'] }] },
    );
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    const res = await packs.importFrom(r.filePaths[0], kind);
    if (res.ok) {
      // New packs come first.
      index = { ...index, packOrder: [res.id, ...index.packOrder.filter((id) => id !== res.id)] };
      await saveIndex().catch((err) => log(`index not saved: ${err.message}`));
      reloadPacks();
      changed();
      toRenderer('packs:changed');
    }
    return res;
  });

  handle('packs:remove', async (_e, req) => {
    const id = req && typeof req === 'object' ? req.id : req;
    if (!core.validPackId(id)) throw new Error('That pack isn’t installed.');
    await packs.remove(id, trash);
    index = { ...index, packOrder: index.packOrder.filter((x) => x !== id), packsDisabled: index.packsDisabled.filter((x) => x !== id) };
    if (!readOnly) await saveIndex().catch((err) => log(`index not saved: ${err.message}`));
    reloadPacks();
    changed();
    toRenderer('packs:changed');
    return true;
  });

  /** Your own custom icons as a pack (never icons from other people's packs). */
  handle('packs:export', async (_e, req) => {
    const name = (req && typeof req.name === 'string' && req.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)) || 'My Icons';
    const author = req && typeof req.author === 'string' ? req.author.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
    const license = req && typeof req.license === 'string' ? req.license.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
    const rows = Object.entries(index.overrides).filter(([, v]) => !v.default && fs.existsSync(path.join(CUSTOM, `${v.h}.png`)));
    if (!rows.length) throw new Error('You have no custom icons to export yet.');
    const r = await showSave({ title: 'Export Your Icons', defaultPath: path.join(app.getPath('documents'), `${core.slug(name) || 'my-icons'}.zip`), filters: [{ name: 'Zip archives', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    const files = [];
    const entries = [];
    const taken = new Set();
    for (const [key, v] of rows) {
      const colon = key.indexOf(':');
      const kind = key.slice(0, colon);
      const value = key.slice(colon + 1);
      // Portable matches: a program's file name, not the path on this PC.
      const match = kind === 'exe' ? { exe: value.split(/[\\/]/).pop() } : { [kind]: value };
      let base = core.slug(v.label || value, 60) || v.h.slice(0, 12);
      for (let i = 2; taken.has(base); i++) base = `${core.slug(v.label || value, 56) || 'icon'}-${i}`;
      taken.add(base);
      const file = `icons/${base}.png`;
      files.push({ name: file, data: await fsp.readFile(path.join(CUSTOM, `${v.h}.png`)) });
      entries.push({ match, file });
    }
    const manifest = { format: core.FORMAT, version: 1, name };
    if (author) manifest.author = author;
    if (license) manifest.license = license;
    manifest.icons = { looks: 'keep', entries };
    files.unshift({ name: 'pack.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
    await writeAtomic(r.filePath, core.writeZip(files));
    return { path: r.filePath, count: entries.length };
  });

  // ---------------------------------------------------------------- serving

  const headers = () => ({ 'Cache-Control': 'max-age=31536000, immutable', 'Access-Control-Allow-Origin': allowOrigin() });
  const notFound = () => new Response('Not found', { status: 404 });

  /** yourmac-file://custom-icon/<sha1>.png and yourmac-file://pack-icon/<id>/<sha1>.png. The query is ignored. */
  function serve(url, request) {
    if (url.host === 'custom-icon') {
      const m = /^\/([a-f0-9]{40})\.png$/.exec(url.pathname);
      return m ? serveFile(path.join(CUSTOM, `${m[1]}.png`), request, headers()) : notFound();
    }
    if (url.host === 'pack-icon') {
      const m = /^\/([a-z0-9-]{1,48})\/([a-f0-9]{40})\.png$/.exec(url.pathname);
      if (!m || !core.validPackId(m[1])) return notFound();
      return serveFile(path.join(roots.packs, m[1], 'icons', `${m[2]}.png`), request, headers());
    }
    return notFound();
  }

  // ---------------------------------------------------------------- tidy up

  /** Custom icon files nothing uses, not named in the last 30 days of history and older than 30 days. */
  async function collectGarbage() {
    if (readOnly) return;
    const month = 30 * 24 * 3600 * 1000;
    const keep = new Set(Object.values(index.overrides).map((v) => v.h).filter(Boolean));
    try {
      const lines = (await fsp.readFile(HISTORY, 'utf8')).split('\n').filter(Boolean);
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          if (Date.now() - e.at < month) for (const h of [e.from, e.to]) if (typeof h === 'string') keep.add(h);
        } catch {
          /* skip */
        }
      }
    } catch {
      /* no history */
    }
    let names = [];
    try {
      names = await fsp.readdir(CUSTOM);
    } catch {
      return;
    }
    let dropped = false;
    for (const n of names) {
      const m = /^([a-f0-9]{40})\.png$/.exec(n);
      if (!m || keep.has(m[1])) continue;
      const file = path.join(CUSTOM, n);
      const st = await fsp.stat(file).catch(() => null);
      if (!st || Date.now() - st.mtimeMs < month) continue;
      await fsp.rm(file, { force: true }).catch(() => undefined);
      delete meta[m[1]];
      dropped = true;
    }
    if (dropped) await saveMeta().catch(() => undefined);
  }
  setTimeout(() => void collectGarbage().catch((err) => log(`tidy up: ${err.message}`)), 10_000).unref?.();

  return { serve, snapshot, packs, roots };
}

module.exports = { createIcons, createConverter, iconRoots };
