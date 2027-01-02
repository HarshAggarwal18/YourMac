'use strict';
/**
 * Packs (docs/packs.md): the person's own icon packs and pointer packs, in one
 * folder each under the Packs root, each described by one pack.json.
 *
 *   Windows:   %LOCALAPPDATA%\YourMac\Packs\<id>\
 *   elsewhere: <userData>/Packs/<id>/
 *
 * The main process owns import (a folder or .zip picked in its own file
 * dialog, never a path from a page), listing, removal and export. What a pack
 * holds after import:
 *
 *   pack.json               the one manifest (format "yourmac-pack", version 1)
 *   icons/<sha1>.png        each icon, converted to a 512 px PNG in the sandbox
 *   icons/meta.json         what is in each icon picture (electron/iconmeta.cjs)
 *   <name>.cur|.ani|.png    pointer files, checked and copied under safe names
 *   LICENSE.txt             the pack's licence text, if it has one
 *   yourmac-import.json     when and from where it was imported, what was skipped,
 *                           and whether Windows could load its pointers
 *
 * A pack with pointers is test-loaded by the helper ("cursors.validatePack")
 * after the copy; if Windows cannot load them the copy is deleted again. With
 * no helper (Linux, a development build) the pointers are kept unverified.
 * Nothing here changes Windows.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const core = require('./icons-core.cjs');
const { iconQuery, validMeta } = require('./iconmeta.cjs');

const IMPORT_FILE = 'yourmac-import.json';
const KEEP_FILES = /^(pack\.json|icon-pack\.json|(licen[cs]e|copying|readme)(\.(txt|md))?)$/i;

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The files of a picked folder: [{ name, data }] with POSIX names relative to
 * it. At most 4 folders deep and 2000 files; hidden files, links and anything
 * that is not a picture, a pointer, pack.json or a licence are left out.
 */
async function readFolder(root) {
  const out = [];
  let total = 0;
  const walk = async (dir, rel, depth) => {
    let list;
    try {
      list = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of list.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (d.name.startsWith('.') || d.name === '__MACOSX' || d.isSymbolicLink()) continue;
      const name = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (depth < core.LIMITS.folderDepth) await walk(path.join(dir, d.name), name, depth + 1);
        continue;
      }
      if (!d.isFile()) continue;
      const ext = core.extOf(d.name);
      if (!core.IMAGE_EXT.has(ext) && !core.POINTER_EXT.has(ext) && !KEEP_FILES.test(d.name)) continue;
      if (out.length >= core.LIMITS.folderFiles) throw new Error(`The folder holds more than ${core.LIMITS.folderFiles} files.`);
      const file = path.join(dir, d.name);
      const st = await fsp.stat(file);
      if (st.size > core.LIMITS.zipEntryBytes) continue;
      total += st.size;
      if (total > core.LIMITS.zipTotalBytes) throw new Error('The folder holds more than 300 MB of pictures and pointers.');
      out.push({ name, data: await fsp.readFile(file) });
    }
  };
  await walk(root, '', 0);
  return out;
}

async function readZipFile(file) {
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new Error('That isn’t a file.');
  if (st.size > core.LIMITS.zipBytes) throw new Error('The zip file is larger than 200 MB.');
  const want = (name) => {
    const base = name.split('/').pop();
    const ext = core.extOf(base);
    return name.split('/').length <= core.LIMITS.folderDepth + 2 && (core.IMAGE_EXT.has(ext) || core.POINTER_EXT.has(ext) || KEEP_FILES.test(base));
  };
  return core.readZip(await fsp.readFile(file), { want });
}

/**
 * createPacks({ root, convert, helperCall, onChanged, log })
 *   convert(buf) -> Promise<{ png: Buffer, meta, srcW, srcH, warning? }> (the sandboxed converter)
 *   helperCall(cmd, args, timeout) -> Promise<result> | null when no helper runs
 */
function createPacks({ root, convert, helperCall, onChanged = () => undefined, onProgress = () => undefined, log = () => undefined }) {
  const dirOf = (id) => {
    if (!core.validPackId(id)) throw new Error('That isn’t a pack YourMac knows.');
    return path.join(root, id);
  };

  async function ids() {
    let list = [];
    try {
      list = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    return list.filter((d) => d.isDirectory() && core.validPackId(d.name)).map((d) => d.name);
  }

  /** One installed pack as it is on disk, or null when its pack.json is missing or not one YourMac reads. */
  async function load(id) {
    const dir = dirOf(id);
    const manifest = await readJson(path.join(dir, 'pack.json'));
    if (!manifest || manifest.format !== core.FORMAT || manifest.version !== 1 || typeof manifest.name !== 'string') return null;
    const info = (await readJson(path.join(dir, IMPORT_FILE))) || {};
    const meta = (await readJson(path.join(dir, 'icons', 'meta.json'))) || {};
    return { id, dir, manifest, info, meta };
  }

  async function loadAll() {
    const out = [];
    for (const id of await ids()) {
      const p = await load(id).catch(() => null);
      if (p) out.push(p);
    }
    return out;
  }

  /** loadAll without waiting: for the snapshot a window reads synchronously when it opens (at most 20 small files). */
  function loadAllSync() {
    const json = (file) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    };
    let list = [];
    try {
      list = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const d of list) {
      if (!d.isDirectory() || !core.validPackId(d.name)) continue;
      const dir = path.join(root, d.name);
      const manifest = json(path.join(dir, 'pack.json'));
      if (!manifest || manifest.format !== core.FORMAT || manifest.version !== 1 || typeof manifest.name !== 'string') continue;
      out.push({ id: d.name, dir, manifest, info: json(path.join(dir, IMPORT_FILE)) || {}, meta: json(path.join(dir, 'icons', 'meta.json')) || {} });
    }
    return out;
  }

  /** The "packs:list" row of a pack. */
  function summary(p) {
    const sections = {};
    const icons = p.manifest.icons;
    if (icons && Array.isArray(icons.entries)) sections.icons = { count: icons.entries.length };
    const pointers = p.manifest.pointers;
    if (pointers && pointers.roles && typeof pointers.roles === 'object') {
      const v = p.info.verified;
      sections.pointers = { roles: core.POINTER_ROLES.filter((r) => Object.hasOwn(pointers.roles, r)), verified: v === true || v === false ? v : null };
    }
    if (p.manifest.windowButtons !== undefined) sections.windowButtons = { supported: false };
    const row = {
      id: p.id,
      name: String(p.manifest.name).slice(0, 80),
      sections,
      bytes: Number.isFinite(p.info.bytes) ? p.info.bytes : 0,
      importedAt: Number.isFinite(p.info.importedAt) ? p.info.importedAt : 0,
    };
    if (typeof p.manifest.author === 'string') row.author = p.manifest.author.slice(0, 80);
    if (typeof p.manifest.license === 'string') row.license = p.manifest.license.slice(0, 80);
    return row;
  }

  /** The icon entries of a pack for the renderer: match lists, the icon's hash and what is in it. */
  function iconEntries(p) {
    const icons = p.manifest.icons;
    if (!icons || !Array.isArray(icons.entries)) return [];
    const ref = (file) => {
      const m = typeof file === 'string' && /^icons\/([a-f0-9]{40})\.png$/.exec(file);
      const meta = m && validMeta(p.meta[m[1]]);
      return meta ? { h: m[1], m: iconQuery(meta) } : null;
    };
    const out = [];
    for (const e of icons.entries) {
      const icon = e && ref(e.file);
      if (!icon || !e.match || typeof e.match !== 'object') continue;
      const match = {};
      for (const k of ['aumid', 'exe', 'name', 'app']) if (Array.isArray(e.match[k])) match[k] = e.match[k].filter((s) => typeof s === 'string').slice(0, 16);
      const entry = { match, icon, file: typeof e.source === 'string' ? e.source.slice(0, 260) : e.file };
      if (e.literal === true) entry.literal = true;
      if (e.variants && typeof e.variants === 'object') {
        const variants = {};
        for (const look of ['dark', 'clear', 'tinted']) {
          const v = ref(e.variants[look]);
          if (v) variants[look] = v;
        }
        if (Object.keys(variants).length) entry.variants = variants;
      }
      out.push(entry);
    }
    return out;
  }

  async function list() {
    return (await loadAll()).map(summary).sort((a, b) => b.importedAt - a.importedAt);
  }

  /** The files of a pack picked in the dialog, with the common root folder removed. */
  async function gather(source, kind) {
    const files = kind === 'zip' ? await readZipFile(source) : await readFolder(source);
    const { names } = core.stripCommonRoot(files.map((f) => f.name));
    return files.map((f, i) => ({ name: names[i], data: f.data })).filter((f) => core.usableEntryName(f.name));
  }

  let busy = false;

  /** Imports the folder or zip file at `source` (a path from the main process's own dialog). */
  async function importFrom(source, kind) {
    if (busy) return { ok: false, error: 'Another pack is being imported. Try again when it has finished.' };
    busy = true;
    let tmp = null;
    try {
      const installed = await ids();
      if (installed.length >= core.LIMITS.maxPacks) return { ok: false, error: `You already have ${core.LIMITS.maxPacks} packs. Remove one first.` };
      const files = await gather(source, kind);
      const byName = new Map(files.map((f) => [f.name, f.data]));
      const names = files.map((f) => f.name);
      const manifestName = core.findManifest(names);
      const sourceName = path.basename(source).replace(/\.zip$/i, '');
      const plan = core.planPack({ names, manifest: manifestName ? byName.get(manifestName) : null, sourceName });
      const warnings = [...plan.warnings];
      const skipped = [...plan.skipped];

      // The files the pack uses, for its id and its copy.
      const used = new Set();
      if (manifestName) used.add(manifestName);
      if (plan.licenseFile) used.add(plan.licenseFile);
      for (const e of plan.icons ? plan.icons.entries : []) {
        used.add(e.file);
        for (const v of Object.values(e.variants || {})) used.add(v);
      }
      for (const f of plan.pointers ? core.pointerFiles(plan.pointers.roles) : []) used.add(f);
      const id = core.packId(plan.name, core.contentHash([...used].map((name) => ({ name, data: byName.get(name) }))));
      if (installed.includes(id)) return { ok: false, error: `“${plan.name}” is already installed.` };

      await fsp.mkdir(root, { recursive: true });
      tmp = path.join(root, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
      await fsp.mkdir(path.join(tmp, 'icons'), { recursive: true });
      const manifest = { format: core.FORMAT, version: 1, name: plan.name };
      for (const k of ['author', 'license', 'homepage', 'description']) if (plan[k]) manifest[k] = plan[k];
      let bytes = 0;

      // Pointers: checked in pure JS first (sizes, counts, offsets), copied under safe names.
      if (plan.pointers) {
        const taken = new Set();
        const rename = new Map();
        const copyName = (f) => {
          if (!rename.has(f)) rename.set(f, core.safeFileName(f, taken));
          return rename.get(f);
        };
        const roles = {};
        for (const [role, spec] of Object.entries(plan.pointers.roles)) {
          const filesOf = typeof spec === 'string' ? [spec] : [...(spec.png || []), ...(spec.frames || [])];
          try {
            for (const f of filesOf) core.checkPointerFile(f, byName.get(f));
          } catch (err) {
            skipped.push({ file: role, reason: err.message });
            continue;
          }
          if (typeof spec === 'string') roles[role] = copyName(spec);
          else if (spec.png) roles[role] = { png: spec.png.map(copyName), hotspot: spec.hotspot, grid: spec.grid };
          else roles[role] = { frames: spec.frames.map(copyName), jiffies: spec.jiffies, hotspot: spec.hotspot, grid: spec.grid };
        }
        for (const [from, to] of rename) {
          const data = byName.get(from);
          await fsp.writeFile(path.join(tmp, to), data);
          bytes += data.length;
        }
        if (Object.keys(roles).length) manifest.pointers = { roles, fallback: plan.pointers.fallback };
      }

      // Icons: every picture converted to a 512 px PNG in the sandboxed converter.
      if (plan.icons) {
        const converted = new Map(); // source file -> sha1 | Error
        const sources = [...new Set(plan.icons.entries.flatMap((e) => [e.file, ...Object.values(e.variants || {})]))];
        const meta = {};
        let done = 0;
        onProgress({ id, done, total: sources.length });
        for (const f of sources) {
          try {
            const r = await convert(byName.get(f));
            const h = sha1(r.png);
            const file = path.join(tmp, 'icons', `${h}.png`);
            if (!meta[h]) {
              await fsp.writeFile(file, r.png);
              bytes += r.png.length;
            }
            meta[h] = r.meta;
            converted.set(f, h);
          } catch (err) {
            converted.set(f, err);
          }
          done += 1;
          if (done % 5 === 0 || done === sources.length) onProgress({ id, done, total: sources.length });
        }
        const entries = [];
        for (const e of plan.icons.entries) {
          const h = converted.get(e.file);
          if (typeof h !== 'string') {
            skipped.push({ file: e.file, reason: (h && h.message) || 'it couldn’t be read' });
            continue;
          }
          const out = { match: e.match, file: `icons/${h}.png`, source: e.file };
          if (e.literal) out.literal = true;
          if (e.variants) {
            const variants = {};
            for (const [look, v] of Object.entries(e.variants)) {
              const vh = converted.get(v);
              if (typeof vh === 'string') variants[look] = `icons/${vh}.png`;
            }
            if (Object.keys(variants).length) out.variants = variants;
          }
          entries.push(out);
        }
        if (entries.length) {
          manifest.icons = { looks: plan.icons.looks, filenameMatching: false, entries };
          await fsp.writeFile(path.join(tmp, 'icons', 'meta.json'), JSON.stringify(meta));
        }
      }

      if (!manifest.icons && !manifest.pointers) {
        const first = skipped[0];
        return { ok: false, error: first ? `Nothing in the pack could be used. “${first.file}”: ${first.reason}.` : 'Nothing in the pack could be used.' };
      }
      if (plan.windowButtons !== undefined) manifest.windowButtons = plan.windowButtons;
      if (plan.licenseFile) {
        const lic = byName.get(plan.licenseFile);
        if (lic && lic.length <= core.LIMITS.licenseBytes) {
          await fsp.writeFile(path.join(tmp, 'LICENSE.txt'), lic);
          manifest.licenseFile = 'LICENSE.txt';
          bytes += lic.length;
        } else warnings.push('The pack’s licence text is larger than 64 KB and was not copied.');
      }
      const manifestText = JSON.stringify(manifest, null, 2);
      await fsp.writeFile(path.join(tmp, 'pack.json'), manifestText);
      bytes += manifestText.length;
      const info = { importedAt: Date.now(), source: sourceName.slice(0, 200), bytes, verified: null, skipped: skipped.slice(0, 200), warnings };
      await fsp.writeFile(path.join(tmp, IMPORT_FILE), JSON.stringify(info, null, 2));
      const dest = dirOf(id);
      await fsp.rename(tmp, dest);
      tmp = null;

      // Pointers: can Windows itself load every file? Only the helper can tell.
      if (manifest.pointers) {
        const verdict = await validatePointers(id);
        if (verdict && verdict.ok === false) {
          await fsp.rm(dest, { recursive: true, force: true }).catch(() => undefined);
          return { ok: false, error: verdict.error };
        }
        if (verdict && verdict.ok === true) {
          info.verified = true;
          await writeAtomic(path.join(dest, IMPORT_FILE), JSON.stringify(info, null, 2));
        } else {
          warnings.push('Windows couldn’t check the pointers now (it can only while YourMac is your desktop). The pack was imported anyway.');
        }
      }
      onChanged({ added: id });
      const out = { ok: true, id };
      if (warnings.length || skipped.length) out.warnings = [...warnings, ...skipped.slice(0, 20).map((s) => `“${s.file}” was skipped: ${s.reason}.`)];
      return out;
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      busy = false;
      if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Asks the helper whether Windows loads every pointer file of a pack.
   * { ok: true } | { ok: false, error } | null (no helper, or it cannot tell).
   */
  async function validatePointers(id) {
    let res;
    try {
      res = await helperCall('cursors.validatePack', { id }, 20_000);
    } catch (err) {
      log(`cursors.validatePack: ${(err && err.message) || err}`);
      return null;
    }
    if (!res || typeof res !== 'object' || typeof res.ok !== 'boolean') return null;
    if (res.ok) return { ok: true };
    const bad = Array.isArray(res.roles) ? res.roles.find((r) => r && r.ok === false) : null;
    const why = (r) => (typeof r === 'string' && r ? ` (${r.slice(0, 200)})` : '');
    const reason = bad ? `Windows can’t use the ${String(bad.name).slice(0, 40)} pointer${why(bad.reason)}.` : `Windows can’t use the pack’s pointers${why(res.reason)}.`;
    return { ok: false, error: `${reason} The pack was not imported.` };
  }

  /** Moves a pack to the Recycle Bin (or deletes it where there is none). */
  async function remove(id, trash) {
    const dir = dirOf(id);
    if (!fs.existsSync(dir)) throw new Error('That pack isn’t installed.');
    try {
      await trash(dir);
    } catch {
      await fsp.rm(dir, { recursive: true, force: true });
    }
    onChanged({ removed: id });
    return true;
  }

  /** Removes every pack (Erase all content and settings). */
  async function removeAll(trash) {
    for (const id of await ids()) await remove(id, trash).catch((err) => log(`remove ${id}: ${err.message}`));
  }

  return { root, ids, load, loadAll, loadAllSync, list, summary, iconEntries, importFrom, remove, removeAll, validatePointers, dirOf };
}

module.exports = { createPacks, readFolder, readZipFile };
