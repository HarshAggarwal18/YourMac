import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

// electron/icons-core.cjs: the pure checks behind custom icons and packs (docs/packs.md).
const core = createRequire(import.meta.url)('../../electron/icons-core.cjs');

// ------------------------------------------------------------------ fixtures

/** A minimal PNG: signature + IHDR (no pixels; the checks read headers only). */
function png(w: number, h: number, colorType = 6): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8;
  ihdr[17] = colorType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(12)]);
}

/** An ICO (type 1) or CUR (type 2) holding the given pictures. */
function icoFile(images: { w: number; h: number; data: Buffer; bits?: number }[], type = 1): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(type, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((img, k) => {
    const p = 6 + 16 * k;
    head[p] = img.w >= 256 ? 0 : img.w;
    head[p + 1] = img.h >= 256 ? 0 : img.h;
    head.writeUInt16LE(type === 2 ? 3 : 1, p + 4); // hotspot x, or planes
    head.writeUInt16LE(type === 2 ? 4 : (img.bits ?? 32), p + 6); // hotspot y, or bit count
    head.writeUInt32LE(img.data.length, p + 8);
    head.writeUInt32LE(offset, p + 12);
    offset += img.data.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.data)]);
}

const cur = (size = 32) => icoFile([{ w: size, h: size, data: png(size, size) }], 2);

function chunk(id: string, body: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.write(id, 0, 'latin1');
  h.writeUInt32LE(body.length, 4);
  return Buffer.concat([h, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** An .ani file: RIFF ACON with anih and a LIST fram of cursor frames. */
function ani(frames: Buffer[], { flags = 1, nFrames = frames.length } = {}): Buffer {
  const anih = Buffer.alloc(36);
  anih.writeUInt32LE(36, 0);
  anih.writeUInt32LE(nFrames, 4);
  anih.writeUInt32LE(nFrames, 8);
  anih.writeUInt32LE(3, 28); // jiffies
  anih.writeUInt32LE(flags, 32);
  const list = chunk('LIST', Buffer.concat([Buffer.from('fram', 'latin1'), ...frames.map((f) => chunk('icon', f))]));
  const body = Buffer.concat([Buffer.from('ACON', 'latin1'), chunk('anih', anih), list]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

interface ZipEntry {
  name: string;
  data: Buffer;
  method?: number;
  flags?: number;
  /** What the directory claims (a bomb lies). */
  usize?: number;
  crc?: number;
}

/** A ZIP written by hand, so tests can make it lie. */
function zip(entries: ZipEntry[], { count }: { count?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const body = method === 8 ? zlib.deflateRawSync(e.data) : e.data;
    const n = Buffer.from(e.name, 'utf8');
    const flags = (e.flags ?? 0) | 0x800;
    const crc = e.crc ?? zlib.crc32(e.data);
    const usize = e.usize ?? e.data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(usize, 22);
    lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(usize, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count ?? entries.length, 8);
  end.writeUInt16LE(count ?? entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const zipFails = (buf: Buffer, message: RegExp) => {
  let err: (Error & { code?: string }) | undefined;
  try {
    core.readZip(buf);
  } catch (e) {
    err = e as Error & { code?: string };
  }
  expect(err?.code).toBe('YOURMAC_ZIP');
  expect(err?.message).toMatch(message);
};

const manifest = (json: unknown) => Buffer.from(JSON.stringify(json));

// ------------------------------------------------------------------ pictures

describe('picture type is read from the bytes', () => {
  it('knows each format YourMac takes', () => {
    expect(core.sniff(png(64, 64))).toBe('png');
    expect(core.sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('jpeg');
    expect(core.sniff(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')]))).toBe('webp');
    expect(core.sniff(Buffer.from('GIF89a\x10\x00\x10\x00', 'latin1'))).toBe('gif');
    expect(core.sniff(Buffer.concat([Buffer.from('BM', 'latin1'), Buffer.alloc(30)]))).toBe('bmp');
    expect(core.sniff(icoFile([{ w: 32, h: 32, data: png(32, 32) }]))).toBe('ico');
    expect(core.sniff(cur())).toBe('cur');
    expect(core.sniff(ani([cur()]))).toBe('ani');
    const icns = Buffer.alloc(16);
    icns.write('icns', 0, 'latin1');
    icns.writeUInt32BE(16, 4);
    expect(core.sniff(icns)).toBe('icns');
    expect(core.sniff(Buffer.from('<?xml version="1.0"?><!-- made by hand --><svg viewBox="0 0 10 10"></svg>'))).toBe('svg');
  });

  it('never goes by the file name and refuses what it does not know', () => {
    expect(core.sniff(Buffer.from('hello, this is text'))).toBeNull();
    expect(core.sniff(Buffer.from('<html><svg></svg></html>'))).toBeNull();
    // Too short to be an icon directory.
    expect(core.sniff(Buffer.from([0, 0, 1, 0, 1, 0]))).toBeNull();
    // An "icns" whose length field does not match the file.
    const icns = Buffer.alloc(16);
    icns.write('icns', 0, 'latin1');
    icns.writeUInt32BE(99, 4);
    expect(core.sniff(icns)).toBeNull();
  });

  it('reads sizes from headers', () => {
    expect(core.headerSize(png(300, 200), 'png')).toEqual({ w: 300, h: 200 });
    const gif = Buffer.from('GIF89a', 'latin1');
    const dims = Buffer.alloc(4);
    dims.writeUInt16LE(48, 0);
    dims.writeUInt16LE(40, 2);
    expect(core.headerSize(Buffer.concat([gif, dims]), 'gif')).toEqual({ w: 48, h: 40 });
    // JPEG: SOI, an APP0 segment, then SOF0 with height 120 and width 160.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x78, 0x00, 0xa0, 0x03, 0, 0, 0, 0, 0, 0]);
    expect(core.headerSize(jpeg, 'jpeg')).toEqual({ w: 160, h: 120 });
    expect(core.headerSize(icoFile([{ w: 16, h: 16, data: png(16, 16) }, { w: 256, h: 256, data: png(256, 256) }]), 'ico')).toEqual({ w: 256, h: 256 });
  });

  it('refuses SVGs with DTDs, stylesheets or no size', () => {
    expect(core.svgProblem(Buffer.from('<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1 1"/>'))).toMatch(/DTD/);
    expect(core.svgProblem(Buffer.from('<?xml-stylesheet href="x.css"?><svg viewBox="0 0 1 1"/>'))).toMatch(/stylesheet/);
    expect(core.svgProblem(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toMatch(/no size/);
    expect(core.svgProblem(Buffer.from('<svg width="64" height="64"></svg>'))).toBeNull();
    expect(core.svgProblem(Buffer.from('<svg viewBox="0 0 64 64"></svg>'))).toBeNull();
    expect(core.svgProblem(Buffer.concat([Buffer.from('<svg viewBox="0 0 1 1">'), Buffer.alloc(1024 * 1024 + 1, 0x20)]))).toMatch(/1 MB/);
  });

  it('prepares pictures for the converter with readable errors', () => {
    expect(() => core.prepareImage(Buffer.alloc(0))).toThrow(/empty/);
    expect(() => core.prepareImage(cur())).toThrow(/isn’t a picture/);
    expect(() => core.prepareImage(png(5000, 100))).toThrow(/no larger than 4096/);
    expect(() => core.prepareImage(png(8, 8))).toThrow(/at least 16/);
    expect(core.prepareImage(png(64, 64)).warning).toMatch(/blurry/);
    expect(core.prepareImage(png(512, 512))).toMatchObject({ type: 'png', mime: 'image/png', warning: undefined });
  });

  it('takes the largest PNG out of an ICO', () => {
    const big = png(256, 256);
    const ico = icoFile([
      { w: 32, h: 32, data: png(32, 32) },
      { w: 256, h: 256, data: big },
      { w: 48, h: 48, data: png(48, 48) },
    ]);
    expect(core.pickIcoPng(ico).equals(big)).toBe(true);
    expect(core.prepareImage(ico)).toMatchObject({ type: 'png' });
    // A bitmap entry: Chromium decodes the ICO itself.
    expect(core.pickIcoPng(icoFile([{ w: 32, h: 32, data: Buffer.alloc(40) }]))).toBeNull();
    // An entry that points past the end.
    const bad = icoFile([{ w: 32, h: 32, data: png(32, 32) }]);
    bad.writeUInt32LE(9999, 6 + 8);
    expect(() => core.pickIcoPng(bad)).toThrow();
  });

  it('takes the largest PNG out of an ICNS and explains JPEG 2000 and damage', () => {
    const el = (type: string, data: Buffer) => {
      const h = Buffer.alloc(8);
      h.write(type, 0, 'latin1');
      h.writeUInt32BE(8 + data.length, 4);
      return Buffer.concat([h, data]);
    };
    const icns = (els: Buffer[]) => {
      const h = Buffer.alloc(8);
      h.write('icns', 0, 'latin1');
      const body = Buffer.concat(els);
      h.writeUInt32BE(8 + body.length, 4);
      return Buffer.concat([h, body]);
    };
    const p512 = png(512, 512);
    expect(core.pickIcnsPng(icns([el('ic07', png(128, 128)), el('ic09', p512)])).data.equals(p512)).toBe(true);
    const jp2 = Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('jP  ', 'latin1'), Buffer.alloc(8)]);
    expect(() => core.pickIcnsPng(icns([el('ic08', jp2)]))).toThrow(/JPEG 2000/);
    // An element of length 0 would loop forever in a naive reader.
    const zero = icns([Buffer.from('ic08\0\0\0\0', 'latin1')]);
    expect(() => core.pickIcnsPng(zero)).toThrow(/damaged/);
  });

  it('accepts only 512 px RGBA PNGs from the converter', () => {
    expect(core.checkOutputPng(png(512, 512))).toBe(true);
    expect(core.checkOutputPng(png(256, 256))).toBe(false);
    expect(core.checkOutputPng(png(512, 512, 2))).toBe(false);
    expect(core.checkOutputPng(Buffer.from('not a png at all, really not, no no no'))).toBe(false);
  });
});

// ------------------------------------------------------------------ zip

describe('zip reader', () => {
  it('reads deflated and stored entries with UTF-8 names and skips folders', () => {
    const buf = zip([
      { name: 'Pack/', data: Buffer.alloc(0), method: 0 },
      { name: 'Pack/Google Chrome.png', data: png(256, 256) },
      { name: 'Pack/Café.png', data: png(128, 128), method: 0 },
    ]);
    const out = core.readZip(buf);
    expect(out.map((e: { name: string }) => e.name)).toEqual(['Pack/Google Chrome.png', 'Pack/Café.png']);
    expect(out[0].data.equals(png(256, 256))).toBe(true);
  });

  it('skips names that escape the pack, hidden files and macOS metadata', () => {
    const buf = zip([
      { name: '../evil.png', data: png(32, 32) },
      { name: '/abs.png', data: png(32, 32) },
      { name: 'C:/drive.png', data: png(32, 32) },
      { name: '__MACOSX/._a.png', data: png(32, 32) },
      { name: 'icons/.hidden.png', data: png(32, 32) },
      { name: 'icons/ok.png', data: png(32, 32) },
    ]);
    expect(core.readZip(buf).map((e: { name: string }) => e.name)).toEqual(['icons/ok.png']);
  });

  it('round-trips what writeZip writes', () => {
    const files = [
      { name: 'pack.json', data: manifest({ format: 'yourmac-pack', version: 1, name: 'Mine' }) },
      { name: 'icons/finder.png', data: png(512, 512) },
    ];
    const out = core.readZip(core.writeZip(files));
    expect(out.map((e: { name: string }) => e.name)).toEqual(['pack.json', 'icons/finder.png']);
    expect(out[1].data.equals(files[1].data)).toBe(true);
  });

  it('refuses a zip bomb that lies about its size', () => {
    // 20 MB of zeros deflate to a few KB; the directory claims 1000 bytes.
    const bomb = zip([{ name: 'bomb.png', data: Buffer.alloc(20 * 1024 * 1024), usize: 1000 }]);
    expect(bomb.length).toBeLessThan(100_000);
    zipFails(bomb, /unpacks to more than it says/);
  });

  it('refuses entries that say they are too large before inflating them', () => {
    zipFails(zip([{ name: 'huge.png', data: Buffer.alloc(10), usize: 17 * 1024 * 1024 }]), /larger than 16 MB/);
  });

  it('refuses too many entries, ZIP64, encryption and unknown methods', () => {
    zipFails(zip([{ name: 'a.png', data: png(16, 16) }], { count: 2001 }), /more than 2000 files/);
    zipFails(zip([{ name: 'a.png', data: png(16, 16) }], { count: 0xffff }), /ZIP64/);
    zipFails(zip([{ name: 'a.png', data: png(16, 16), flags: 1 }]), /password-protected/);
    zipFails(zip([{ name: 'a.png', data: png(16, 16), method: 14 }]), /compression method/);
  });

  it('refuses damaged archives', () => {
    zipFails(zip([{ name: 'a.png', data: png(16, 16), crc: 1234 }]), /damaged/);
    zipFails(Buffer.from('this is not a zip file, just some text that is long enough'), /isn’t a zip/);
    const truncated = zip([{ name: 'a.png', data: png(64, 64) }]);
    truncated.writeUInt32LE(truncated.length, truncated.length - 6); // directory offset past the end
    zipFails(truncated, /damaged/);
  });

  it('drops a root folder every file shares', () => {
    expect(core.stripCommonRoot(['My Pack/a.png', 'My Pack/b/c.png'])).toEqual({ root: 'My Pack', names: ['a.png', 'b/c.png'] });
    expect(core.stripCommonRoot(['a.png', 'My Pack/b.png']).root).toBe('');
  });
});

// ------------------------------------------------------------------ ids and keys

describe('pack ids and icon keys', () => {
  it('makes ids from the name and the content hash', () => {
    const hash = core.contentHash([
      { name: 'a.png', data: png(16, 16) },
      { name: 'b.png', data: png(32, 32) },
    ]);
    const again = core.contentHash([
      { name: 'b.png', data: png(32, 32) },
      { name: 'a.png', data: png(16, 16) },
    ]);
    expect(hash).toBe(again);
    expect(hash).toMatch(core.HASH64);
    const id = core.packId('Soft Glass — Icons!', hash);
    expect(id).toBe(`soft-glass-icons-${hash.slice(0, 6)}`);
    expect(core.validPackId(id)).toBe(true);
    expect(core.packId('日本語', hash)).toBe(`pack-${hash.slice(0, 6)}`);
    expect(core.packId('x'.repeat(200), hash).length).toBeLessThanOrEqual(48);
    expect(core.validPackId('../etc')).toBe(false);
    expect(core.validPackId('-a')).toBe(false);
  });

  it('checks the keys custom icons are saved under', () => {
    expect(core.validOverrideKey('app:finder')).toBe(true);
    expect(core.validOverrideKey('app:../x')).toBe(false);
    expect(core.validOverrideKey('aumid:microsoft.windowscalculator_8wekyb3d8bbwe!app')).toBe(true);
    expect(core.validOverrideKey('aumid:Microsoft.WindowsCalculator')).toBe(false);
    expect(core.validOverrideKey('exe:c:\\program files\\google\\chrome\\application\\chrome.exe', 'win32')).toBe(true);
    expect(core.validOverrideKey('exe:chrome.exe', 'win32')).toBe(false);
    expect(core.validOverrideKey('exe:/usr/bin/gimp', 'linux')).toBe(true);
    expect(core.validOverrideKey('name:google chrome')).toBe(true);
    expect(core.validOverrideKey('name:Google  Chrome')).toBe(false);
    expect(core.validOverrideKey('file:/etc/passwd')).toBe(false);
  });
});

// ------------------------------------------------------------------ manifests

describe('pack manifests', () => {
  it('reads a unified pack.json with icons, pointers and window buttons', () => {
    const names = ['pack.json', 'icons/chrome.png', 'icons/chrome-dark.png', 'icons/word.svg', 'pointers/arrow.cur', 'pointers/busy.ani', 'pointers/hand-32.png', 'pointers/hand-64.png', 'LICENSE.txt'];
    const plan = core.planPack({
      names,
      sourceName: 'folder',
      manifest: manifest({
        format: 'yourmac-pack',
        version: 1,
        name: 'Soft Glass',
        author: 'Me',
        license: 'CC-BY-4.0',
        licenseFile: 'LICENSE.txt',
        icons: {
          looks: 'follow',
          entries: [
            { match: { exe: 'chrome.exe', name: 'Google Chrome' }, file: 'icons/chrome.png', variants: { dark: 'icons/chrome-dark.png' } },
            { match: { aumid: 'Microsoft.Office.WINWORD.EXE.15' }, file: 'icons/word.svg' },
            { match: { name: 'Sneaky' }, file: '../outside.png' },
          ],
        },
        pointers: {
          roles: { arrow: 'pointers/arrow.cur', Wait: 'pointers/busy.ani', Hand: { png: ['pointers/hand-32.png', 'pointers/hand-64.png'], hotspot: [10, 2] }, Bogus: 'x.cur' },
          fallback: 'windows',
        },
        windowButtons: { close: 'x.png' },
      }),
    });
    expect(plan).toMatchObject({ name: 'Soft Glass', author: 'Me', license: 'CC-BY-4.0', licenseFile: 'LICENSE.txt', windowButtons: { close: 'x.png' } });
    expect(plan.icons.looks).toBe('follow');
    expect(plan.icons.entries).toHaveLength(2);
    expect(plan.icons.entries[0]).toMatchObject({ match: { exe: ['chrome.exe'], name: ['google chrome'] }, file: 'icons/chrome.png', variants: { dark: 'icons/chrome-dark.png' } });
    expect(plan.icons.entries[1].match.aumid).toEqual(['microsoft.office.winword.exe.15']);
    expect(plan.pointers).toEqual({
      roles: { Arrow: 'pointers/arrow.cur', Wait: 'pointers/busy.ani', Hand: { png: ['pointers/hand-32.png', 'pointers/hand-64.png'], hotspot: [10, 2] } },
      fallback: 'windows',
    });
    expect(plan.skipped.map((s: { file: string }) => s.file)).toEqual(expect.arrayContaining(['../outside.png', 'Bogus']));
    expect(plan.warnings.join(' ')).toMatch(/window buttons/);
  });

  it('refuses packs for a newer YourMac, or with no name', () => {
    expect(() => core.planPack({ names: ['pack.json', 'a.png'], sourceName: 'x', manifest: manifest({ format: 'yourmac-pack', version: 2, name: 'N' }) })).toThrow(/newer version/);
    expect(() => core.planPack({ names: ['pack.json', 'a.png'], sourceName: 'x', manifest: manifest({ format: 'yourmac-pack', version: 1, icons: {} }) })).toThrow(/needs a name/);
    expect(() => core.planPack({ names: ['pack.json'], sourceName: 'x', manifest: Buffer.from('{ not json') })).toThrow(/valid JSON/);
    expect(() => core.planPack({ names: ['pack.json'], sourceName: 'x', manifest: manifest({ name: 'Who knows' }) })).toThrow(/isn’t a YourMac pack/);
  });

  it('reads the icon-pack.json form', () => {
    const names = ['icon-pack.json', 'Finder.png', 'Safari.png', 'edge.png'];
    expect(core.findManifest(names)).toBe('icon-pack.json');
    const plan = core.planPack({
      names,
      sourceName: 'zip',
      manifest: manifest({ format: 'yourmac-icon-pack', version: 1, name: 'Old Style', entries: [{ match: { exe: 'msedge.exe' }, file: 'edge.png' }], filenameMatching: true }),
    });
    expect(plan.name).toBe('Old Style');
    expect(plan.pointers).toBeUndefined();
    expect(plan.icons.entries[0]).toMatchObject({ match: { exe: ['msedge.exe'] }, file: 'edge.png' });
    // With filenameMatching on, the other pictures match by their names, literally.
    expect(plan.icons.entries.slice(1).map((e: { file: string }) => e.file)).toEqual(['Finder.png', 'Safari.png']);
    expect(plan.icons.entries[1]).toMatchObject({ match: { app: ['finder'], name: ['finder'], exe: ['finder.exe'] }, literal: true });
  });

  it('reads the {"type":"pointers"} form', () => {
    const plan = core.planPack({
      names: ['pack.json', 'a.cur', 'w.ani'],
      sourceName: 'p',
      manifest: manifest({ type: 'pointers', name: 'Dark Pointers', roles: { Arrow: 'a.cur', AppStarting: 'w.ani' } }),
    });
    expect(plan).toMatchObject({ name: 'Dark Pointers', pointers: { roles: { Arrow: 'a.cur', AppStarting: 'w.ani' }, fallback: 'yourmac' } });
    expect(plan.icons).toBeUndefined();
  });

  it('matches a plain folder of pictures by file name', () => {
    const plan = core.planPack({ names: ['Google Chrome.png', 'Visual Studio Code.svg', 'readme.txt', 'msedge.ico'], manifest: null, sourceName: 'My Icons' });
    expect(plan.name).toBe('My Icons');
    expect(plan.icons.looks).toBe('keep');
    expect(plan.icons.entries.map((e: { file: string }) => e.file)).toEqual(['Google Chrome.png', 'Visual Studio Code.svg', 'msedge.ico']);
    expect(plan.icons.entries[2].match.exe).toEqual(['msedge.exe']);
  });

  it('maps a plain folder of Windows pointer files by name', () => {
    const names = ['aero_arrow.cur', 'aero_arrow_xl.cur', 'aero_busy.ani', 'aero_working.ani', 'aero_link.cur', 'aero_ns.cur', 'aero_nwse.cur', 'aero_unavail.cur', 'Text Select.cur', 'mystery.cur', 'LICENSE'];
    const plan = core.planPack({ names, manifest: null, sourceName: 'Aero-like' });
    expect(plan.icons).toBeUndefined();
    expect(plan.licenseFile).toBe('LICENSE');
    expect(plan.pointers.roles).toEqual({
      Arrow: 'aero_arrow.cur',
      Wait: 'aero_busy.ani',
      AppStarting: 'aero_working.ani',
      Hand: 'aero_link.cur',
      SizeNS: 'aero_ns.cur',
      SizeNWSE: 'aero_nwse.cur',
      No: 'aero_unavail.cur',
      IBeam: 'Text Select.cur',
    });
    const skipped = plan.skipped.map((s: { file: string }) => s.file);
    expect(skipped).toEqual(expect.arrayContaining(['aero_arrow_xl.cur', 'mystery.cur']));
  });

  it('keeps pointer pictures out of icon matching in a mixed pack', () => {
    const plan = core.planPack({
      names: ['pack.json', 'finder.png', 'hand.png'],
      sourceName: 'x',
      manifest: manifest({ format: 'yourmac-pack', version: 1, name: 'Mixed', icons: {}, pointers: { roles: { Hand: { png: ['hand.png'] } } } }),
    });
    expect(plan.icons.entries.map((e: { file: string }) => e.file)).toEqual(['finder.png']);
    expect(plan.pointers.roles.Hand).toEqual({ png: ['hand.png'], hotspot: [0, 0] });
  });

  it('skips pointer specs the helper would refuse', () => {
    const many = Array.from({ length: 9 }, (_, i) => `h${i}.png`);
    const plan = core.planPack({
      names: ['pack.json', 'a.cur', ...many],
      sourceName: 'x',
      manifest: manifest({
        format: 'yourmac-pack',
        version: 1,
        name: 'Limits',
        pointers: {
          roles: {
            Arrow: 'a.cur',
            Hand: { png: many },
            Help: { png: ['h0.png'], grid: 32, hotspot: [32, 0] },
            Wait: { frames: ['h0.png'], jiffies: 0 },
            IBeam: 'h0.png',
          },
        },
      }),
    });
    expect(Object.keys(plan.pointers.roles)).toEqual(['Arrow']);
    expect(plan.skipped.map((s: { file: string }) => s.file)).toEqual(['Hand', 'Help', 'Wait', 'h0.png']);
  });

  it('refuses a pack with nothing usable', () => {
    expect(() => core.planPack({ names: ['readme.txt'], manifest: null, sourceName: 'x' })).toThrow(/no icons or pointers/);
    expect(() =>
      core.planPack({ names: ['pack.json', 'x.png'], sourceName: 'x', manifest: manifest({ format: 'yourmac-pack', version: 1, name: 'Buttons', windowButtons: {} }) }),
    ).toThrow(/only window buttons/);
  });

  it('names pointer roles like Windows does', () => {
    expect(core.pointerRoleOf('Normal Select.cur')).toBe('Arrow');
    expect(core.pointerRoleOf('Help Select.cur')).toBe('Help');
    expect(core.pointerRoleOf('Working in Background.ani')).toBe('AppStarting');
    expect(core.pointerRoleOf('Busy.ani')).toBe('Wait');
    expect(core.pointerRoleOf('Precision Select.cur')).toBe('Crosshair');
    expect(core.pointerRoleOf('Handwriting.cur')).toBe('NWPen');
    expect(core.pointerRoleOf('Unavailable.cur')).toBe('No');
    expect(core.pointerRoleOf('Vertical Resize.cur')).toBe('SizeNS');
    expect(core.pointerRoleOf('Horizontal Resize.cur')).toBe('SizeWE');
    expect(core.pointerRoleOf('Diagonal Resize 1.cur')).toBe('SizeNWSE');
    expect(core.pointerRoleOf('Diagonal Resize 2.cur')).toBe('SizeNESW');
    expect(core.pointerRoleOf('Move.cur')).toBe('SizeAll');
    expect(core.pointerRoleOf('Alternate Select.cur')).toBe('UpArrow');
    expect(core.pointerRoleOf('Link Select.cur')).toBe('Hand');
    expect(core.pointerRoleOf('Location Select.cur')).toBe('Pin');
    expect(core.pointerRoleOf('Person Select.cur')).toBe('Person');
    expect(core.pointerRoleOf('sizenesw.cur')).toBe('SizeNESW');
    expect(core.pointerRoleOf('something.cur')).toBeNull();
  });
});

// ------------------------------------------------------------------ pointer files

describe('pointer file checks', () => {
  it('accepts well-formed .cur and .ani files', () => {
    expect(() => core.checkPointerFile('a.cur', cur())).not.toThrow();
    expect(() => core.checkPointerFile('w.ani', ani([cur(), cur()]))).not.toThrow();
    expect(() => core.checkPointerFile('h.png', png(48, 48))).not.toThrow();
  });

  it('refuses damaged or unsupported pointer files', () => {
    expect(() => core.checkPointerFile('a.cur', icoFile([{ w: 32, h: 32, data: png(32, 32) }], 1))).toThrow(/isn’t a \.cur/);
    const bad = cur();
    bad.writeUInt32LE(9999, 6 + 12);
    expect(() => core.checkPointerFile('a.cur', bad)).toThrow(/damaged/);
    expect(() => core.checkPointerFile('w.ani', ani([cur()], { flags: 0 }))).toThrow(/raw frames/);
    expect(() => core.checkPointerFile('w.ani', ani([cur()], { nFrames: 0 }))).toThrow(/0 frames/);
    expect(() => core.checkPointerFile('w.ani', ani([Buffer.from('garbage!garbage!garbage!')]))).toThrow();
    expect(() => core.checkPointerFile('h.png', png(48, 32))).toThrow(/square/);
    expect(() => core.checkPointerFile('h.png', png(512, 512))).toThrow(/square and at most 256/);
    expect(() => core.checkPointerFile('x.txt', Buffer.from('x'))).toThrow(/isn’t a pointer/);
  });

  it('gives copied pointer files safe, unique names', () => {
    const taken = new Set<string>();
    expect(core.safeFileName('pointers/Normal Select.cur', taken)).toBe('Normal_Select.cur');
    expect(core.safeFileName('other/Normal Select.cur', taken)).toBe('Normal_Select-2.cur');
    expect(core.safeFileName('../..\\pack.json', new Set())).not.toMatch(/\.\./);
    expect(core.safeFileName('LICENSE.txt', new Set())).toBe('LICENSE-2.txt');
  });
});
