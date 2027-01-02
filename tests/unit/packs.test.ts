import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// electron/packs.cjs: import, list and removal of packs (docs/packs.md), run
// in Node with a stand-in for the sandboxed converter and the helper.
const require = createRequire(import.meta.url);
const { createPacks } = require('../../electron/packs.cjs');
const { writeZip } = require('../../electron/icons-core.cjs');

function png(w: number, h: number, seed = 0): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8;
  ihdr[17] = 6;
  const tail = Buffer.alloc(12);
  tail.writeUInt32BE(seed, 0);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, tail]);
}

function cur(): Buffer {
  const data = png(32, 32);
  const head = Buffer.alloc(22);
  head.writeUInt16LE(2, 2);
  head.writeUInt16LE(1, 4);
  head[6] = 32;
  head[7] = 32;
  head.writeUInt32LE(data.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, data]);
}

/** Stands in for the converter window: every picture becomes a distinct "512 px PNG". */
const convert = async (buf: Buffer) => {
  const h = crypto.createHash('sha1').update(buf).digest();
  return { png: png(512, 512, h.readUInt32BE(0)), meta: { w: 512, h: 512, content: { x: 32, y: 32, w: 448, h: 448 }, opaqueCorners: false }, srcW: 256, srcH: 256 };
};

let dir: string;
let root: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yourmac-packs-'));
  root = path.join(dir, 'Packs');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function folder(name: string, files: Record<string, Buffer | string>): string {
  const base = path.join(dir, 'src', name);
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), data);
  }
  return base;
}

const unified = (extra: object) => JSON.stringify({ format: 'yourmac-pack', version: 1, name: 'Soft Glass', author: 'Me', license: 'CC0-1.0', ...extra });

describe('pack import', () => {
  it('imports a plain folder of pictures into a managed copy with one pack.json', async () => {
    const packs = createPacks({ root, convert, helperCall: () => null });
    const src = folder('My Icons', { 'Google Chrome.png': png(256, 256, 1), 'Finder.png': png(256, 256, 2), 'notes.txt': 'not a picture', '.hidden.png': png(64, 64) });
    const r = await packs.importFrom(src, 'folder');
    expect(r.ok).toBe(true);
    expect(r.id).toMatch(/^my-icons-[a-f0-9]{6}$/);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, r.id, 'pack.json'), 'utf8'));
    expect(manifest).toMatchObject({ format: 'yourmac-pack', version: 1, name: 'My Icons', icons: { looks: 'keep', filenameMatching: false } });
    expect(manifest.icons.entries).toHaveLength(2);
    for (const e of manifest.icons.entries) {
      expect(e.file).toMatch(/^icons\/[a-f0-9]{40}\.png$/);
      expect(fs.existsSync(path.join(root, r.id, e.file))).toBe(true);
    }
    const [row] = await packs.list();
    expect(row).toMatchObject({ id: r.id, name: 'My Icons', sections: { icons: { count: 2 } } });
    expect(row.sections.pointers).toBeUndefined();
    const entries = packs.iconEntries((await packs.loadAll())[0]);
    expect(entries.map((e: { file: string }) => e.file).sort()).toEqual(['Finder.png', 'Google Chrome.png']);
    expect(entries[0].icon.h).toMatch(/^[a-f0-9]{40}$/);
    // Nothing is left behind from the build.
    expect(fs.readdirSync(root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('imports a zip with both sections and keeps pointers unverified without a helper', async () => {
    const zipPath = path.join(dir, 'soft.zip');
    fs.writeFileSync(
      zipPath,
      writeZip([
        { name: 'Soft Glass/pack.json', data: Buffer.from(unified({ icons: { entries: [{ match: { exe: 'chrome.exe' }, file: 'icons/chrome.png' }] }, pointers: { roles: { Arrow: 'pointers/arrow.cur' } }, windowButtons: {} })) },
        { name: 'Soft Glass/icons/chrome.png', data: png(256, 256, 3) },
        { name: 'Soft Glass/pointers/arrow.cur', data: cur() },
      ]),
    );
    const packs = createPacks({ root, convert, helperCall: () => null });
    const r = await packs.importFrom(zipPath, 'zip');
    expect(r.ok).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/couldn’t check the pointers/);
    expect(r.warnings.join(' ')).toMatch(/window buttons/);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, r.id, 'pack.json'), 'utf8'));
    // Pointer files sit at the top of the pack under safe names.
    expect(manifest.pointers).toEqual({ roles: { Arrow: 'arrow.cur' }, fallback: 'yourmac' });
    expect(fs.existsSync(path.join(root, r.id, 'arrow.cur'))).toBe(true);
    const [row] = await packs.list();
    expect(row).toMatchObject({ name: 'Soft Glass', author: 'Me', license: 'CC0-1.0', sections: { icons: { count: 1 }, pointers: { roles: ['Arrow'], verified: null }, windowButtons: { supported: false } } });
  });

  it('asks the helper to test-load pointers, and drops the copy when Windows refuses them', async () => {
    const calls: unknown[] = [];
    const src = folder('Pointers', { 'aero_arrow.cur': cur(), 'aero_link.cur': cur() });
    const refuse = createPacks({
      root,
      convert,
      helperCall: async (cmd: string, args: unknown) => {
        calls.push([cmd, args]);
        return { ok: false, roles: [{ name: 'Arrow', ok: true }, { name: 'Hand', ok: false, reason: 'LoadImageW failed' }] };
      },
    });
    const bad = await refuse.importFrom(src, 'folder');
    expect(bad).toEqual({ ok: false, error: 'Windows can’t use the Hand pointer (LoadImageW failed). The pack was not imported.' });
    expect(calls).toEqual([['cursors.validatePack', { id: expect.stringMatching(/^pointers-[a-f0-9]{6}$/) }]]);
    expect(fs.readdirSync(root)).toEqual([]);

    const accept = createPacks({ root, convert, helperCall: async () => ({ ok: true, roles: [] }) });
    const good = await accept.importFrom(src, 'folder');
    expect(good.ok).toBe(true);
    expect((await accept.list())[0].sections.pointers).toEqual({ roles: ['Arrow', 'Hand'], verified: true });
  });

  it('refuses the same pack twice and removes packs', async () => {
    const packs = createPacks({ root, convert, helperCall: () => null });
    const src = folder('Twice', { 'finder.png': png(256, 256, 4) });
    const first = await packs.importFrom(src, 'folder');
    expect(first.ok).toBe(true);
    expect(await packs.importFrom(src, 'folder')).toEqual({ ok: false, error: '“Twice” is already installed.' });
    const trashed: string[] = [];
    await packs.remove(first.id, async (p: string) => {
      trashed.push(p);
      fs.rmSync(p, { recursive: true });
    });
    expect(trashed).toEqual([path.join(root, first.id)]);
    expect(await packs.list()).toEqual([]);
    await expect(packs.remove('../../etc', async () => undefined)).rejects.toThrow(/isn’t a pack/);
  });

  it('reports pictures the converter refuses and fails when nothing is left', async () => {
    const failing = async () => {
      throw new Error('The picture is fully transparent.');
    };
    const packs = createPacks({ root, convert: failing, helperCall: () => null });
    const r = await packs.importFrom(folder('Empty', { 'finder.png': png(256, 256) }), 'folder');
    expect(r).toEqual({ ok: false, error: 'Nothing in the pack could be used. “finder.png”: The picture is fully transparent..' });
    expect(fs.readdirSync(root)).toEqual([]);
  });
});
