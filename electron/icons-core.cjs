'use strict';
/**
 * The pure parts of custom icons and packs (no Electron import, like paths.cjs
 * and iconmeta.cjs, so they are unit-tested in tests/unit/icons-core.test.ts):
 *
 * - what a file is, by its content only, and its pixel size from the header,
 *   so nothing over the limits ever reaches a decoder;
 * - the PNG inside an ICO or ICNS file (Chromium draws an ICO whose 512 px
 *   entry is a PNG as a blank picture, so YourMac takes the PNG out itself);
 * - a small ZIP reader and writer on node:zlib with limits against zip bombs;
 * - pack.json: the one versioned manifest of a pack (docs/packs.md), the older
 *   icon-pack.json and pointer pack.json forms it also accepts, and the
 *   automatic matching for a plain folder of pictures or pointer files;
 * - structural checks of .cur and .ani pointer files.
 *
 * Nothing here decodes pixels. Names inside a pack are only ever used to match
 * files to each other, never as paths on disk.
 */
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const KiB = 1024;
const MiB = 1024 * 1024;

const LIMITS = Object.freeze({
  rasterBytes: 8 * MiB, // PNG, JPEG, WebP, GIF, BMP
  svgBytes: 1 * MiB,
  containerBytes: 16 * MiB, // ICO and ICNS
  maxSide: 4096,
  minSide: 16,
  blurrySide: 128,
  outSize: 512,
  outPngBytes: 4 * MiB,
  zipBytes: 200 * MiB,
  zipEntries: 2000,
  zipEntryBytes: 16 * MiB,
  zipTotalBytes: 300 * MiB,
  manifestBytes: 256 * KiB,
  manifestEntries: 2000,
  licenseBytes: 64 * KiB,
  maxPacks: 20,
  maxOverrides: 2000,
  folderDepth: 4,
  folderFiles: 2000,
  pointerBytes: 8 * MiB,
  pointerImages: 16,
  pointerPngSizes: 8,
  pointerSide: 256,
  aniFrames: 256,
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (buf) => buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG);

/** Picture files a pack or "Change Icon…" may hold, by extension (the content decides in the end). */
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg', 'ico', 'icns', 'gif', 'bmp']);
const POINTER_EXT = new Set(['cur', 'ani']);
const extOf = (name) => {
  const m = /\.([a-z0-9]{1,5})$/i.exec(String(name));
  return m ? m[1].toLowerCase() : '';
};

const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' };

// ------------------------------------------------------------------ type and size

function looksLikeSvg(buf) {
  if (buf.length > LIMITS.svgBytes) return false;
  let s = buf.toString('utf8', 0, Math.min(buf.length, 4096)).replace(/^\uFEFF/, '');
  // An XML declaration and comments may come first.
  s = s.replace(/^\s*<\?xml[^>]*\?>/, '').replace(/^(\s*<!--[\s\S]*?-->)*/, '').trimStart();
  return /^<svg[\s>]/i.test(s);
}

/**
 * What the bytes are, by content only (never by file name or MIME type):
 * 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'ico' | 'icns' | 'svg' | 'cur' | 'ani' | null.
 */
function sniff(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (isPng(buf)) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF') {
    const form = buf.toString('latin1', 8, 12);
    if (form === 'WEBP') return 'webp';
    if (form === 'ACON') return 'ani';
    return null;
  }
  if (buf.length >= 6) {
    const head = buf.toString('latin1', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return 'gif';
  }
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp';
  if (buf.length >= 22 && buf.readUInt16LE(0) === 0 && buf.readUInt16LE(4) > 0) {
    const type = buf.readUInt16LE(2);
    if (type === 1) return 'ico';
    if (type === 2) return 'cur';
  }
  if (buf.length >= 8 && buf.toString('latin1', 0, 4) === 'icns' && buf.readUInt32BE(4) === buf.length) return 'icns';
  if (looksLikeSvg(buf)) return 'svg';
  return null;
}

/** Why an SVG is refused, or null. Chromium draws SVG pictures with scripts off and no loads; this is defence in depth. */
function svgProblem(buf) {
  if (buf.length > LIMITS.svgBytes) return 'This SVG file is larger than 1 MB.';
  const s = buf.toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) return 'This SVG file uses a DTD or entities, which icons don’t need. Save it again without them.';
  if (/<\?xml-stylesheet/i.test(s)) return 'This SVG file links a stylesheet, which icons don’t allow.';
  const root = /<svg\b([^>]*)>/i.exec(s);
  if (!root) return 'This SVG file has no <svg> element.';
  const attrs = root[1];
  const has = (n) => new RegExp(`(^|\\s)${n}\\s*=\\s*["'][^"']+["']`, 'i').test(attrs);
  // Chromium lays out an SVG with neither at 300x150 and does not scale it.
  if (!has('viewBox') && !(has('width') && has('height'))) return 'This SVG file has no size (a viewBox, or a width and height). Add one and try again.';
  return null;
}

/** Width and height from the header, without decoding pixels; null if unknown. */
function headerSize(buf, type) {
  try {
    if (type === 'png') {
      if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (type === 'gif') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (type === 'bmp') return { w: Math.abs(buf.readInt32LE(18)), h: Math.abs(buf.readInt32LE(22)) };
    if (type === 'webp') {
      const chunk = buf.toString('latin1', 12, 16);
      if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        if (buf[20] !== 0x2f) return null;
        const b = buf.readUInt32LE(21);
        return { w: 1 + (b & 0x3fff), h: 1 + ((b >>> 14) & 0x3fff) };
      }
      if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (type === 'jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const m = buf[i + 1];
        if (m === 0xff) {
          i += 1; // fill byte
          continue;
        }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
          i += 2;
          continue;
        }
        const len = buf.readUInt16BE(i + 2);
        // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        if (len < 2) return null;
        i += 2 + len;
      }
      return null;
    }
    if (type === 'ico' || type === 'cur') {
      const best = icoEntries(buf).sort((a, b) => b.w * b.h - a.w * a.h)[0];
      return best ? { w: best.w, h: best.h } : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Throws a readable error for a picture that is too large or too small; returns a warning for a small one. */
function checkSize(size) {
  if (!size || !(size.w > 0) || !(size.h > 0)) throw new Error('The picture’s size couldn’t be read.');
  if (size.w > LIMITS.maxSide || size.h > LIMITS.maxSide) throw new Error(`The picture is ${size.w} × ${size.h} pixels. Use one no larger than ${LIMITS.maxSide} pixels on a side.`);
  if (size.w < LIMITS.minSide || size.h < LIMITS.minSide) throw new Error(`The picture is only ${size.w} × ${size.h} pixels. Use one at least ${LIMITS.minSide} pixels on a side.`);
  if (Math.max(size.w, size.h) < LIMITS.blurrySide) return `The picture is only ${size.w} × ${size.h} pixels, so the icon may look blurry.`;
  return undefined;
}

// ------------------------------------------------------------------ ICO and ICNS

/** The directory of an ICO or CUR file, bounds-checked. Throws on a damaged file. */
function icoEntries(buf) {
  if (buf.length < 6) throw new Error('damaged icon file');
  const n = buf.readUInt16LE(4);
  if (n < 1 || 6 + 16 * n > buf.length) throw new Error('damaged icon file');
  const out = [];
  for (let k = 0; k < n; k++) {
    const p = 6 + 16 * k;
    const size = buf.readUInt32LE(p + 8);
    const offset = buf.readUInt32LE(p + 12);
    if (size < 1 || offset < 6 + 16 * n || offset + size > buf.length) throw new Error('damaged icon file');
    out.push({ w: buf[p] || 256, h: buf[p + 1] || 256, bitCount: buf.readUInt16LE(p + 6), hotX: buf.readUInt16LE(p + 4), hotY: buf.readUInt16LE(p + 6), size, offset });
  }
  return out;
}

/**
 * The PNG bytes of an ICO's best entry (largest area, then highest bit depth,
 * the order Chromium uses), or null when that entry is a bitmap (Chromium then
 * decodes the whole ICO).
 */
function pickIcoPng(buf) {
  const entries = icoEntries(buf).sort((a, b) => b.w * b.h - a.w * a.h || b.bitCount - a.bitCount);
  const best = entries[0];
  const data = buf.subarray(best.offset, best.offset + best.size);
  return isPng(data) ? Buffer.from(data) : null;
}

// ICNS element types that hold PNG (or JPEG 2000) data, and their pixel size.
// The table is the one in @fiahfy/icns (MIT), dist/icns.js `supportedIconTypes`.
const ICNS_PNG_TYPES = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 };

/** The largest PNG inside an .icns file. Throws a readable error for formats Chromium cannot decode. */
function pickIcnsPng(buf) {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'icns') throw new Error('This isn’t an ICNS file.');
  const total = buf.readUInt32BE(4);
  if (total !== buf.length) throw new Error('This ICNS file is damaged.');
  let pos = 8;
  let best = null;
  let sawJp2 = false;
  while (pos + 8 <= total) {
    const type = buf.toString('latin1', pos, pos + 4);
    const len = buf.readUInt32BE(pos + 4);
    // A length of 0 would never advance (one npm ICNS parser loops forever on it).
    if (len < 8 || pos + len > total) throw new Error('This ICNS file is damaged.');
    const data = buf.subarray(pos + 8, pos + len);
    const size = ICNS_PNG_TYPES[type];
    if (size) {
      if (isPng(data)) {
        if (!best || size > best.size) best = { size, type, data: Buffer.from(data) };
      } else if (data.length >= 12 && data.readUInt32BE(0) === 12 && data.toString('latin1', 4, 8) === 'jP  ') {
        sawJp2 = true;
      }
    }
    pos += len;
  }
  if (!best) {
    throw new Error(
      sawJp2
        ? 'This ICNS file uses an older format (JPEG 2000) that YourMac can’t read. Save the icon as a PNG first.'
        : 'This ICNS file has no picture YourMac can read. Save the icon as a PNG first.',
    );
  }
  return best;
}

/**
 * What to hand the sandboxed converter for a picture file: { type, mime, bytes, warning? }.
 * Throws a sentence a person can read for anything YourMac will not try to decode.
 */
function prepareImage(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('The file is empty.');
  let type = sniff(buf);
  if (!type || type === 'cur' || type === 'ani') {
    throw new Error('This file isn’t a picture YourMac can use. Use a PNG, JPEG, WebP, SVG, ICO or ICNS file.');
  }
  const limit = type === 'svg' ? LIMITS.svgBytes : type === 'ico' || type === 'icns' ? LIMITS.containerBytes : LIMITS.rasterBytes;
  if (buf.length > limit) throw new Error(`The picture is larger than ${Math.round(limit / MiB)} MB.`);
  let bytes = buf;
  if (type === 'svg') {
    const problem = svgProblem(buf);
    if (problem) throw new Error(problem);
    return { type, mime: MIME.svg, bytes };
  }
  if (type === 'icns') {
    bytes = pickIcnsPng(buf).data;
    type = 'png';
  } else if (type === 'ico') {
    let png;
    try {
      png = pickIcoPng(buf);
    } catch {
      throw new Error('This icon file is damaged.');
    }
    if (png) {
      bytes = png;
      type = 'png';
    }
  }
  if (type !== 'ico' && bytes.length > LIMITS.rasterBytes) throw new Error(`The picture is larger than ${Math.round(LIMITS.rasterBytes / MiB)} MB.`);
  const warning = checkSize(headerSize(bytes, type));
  return { type, mime: MIME[type], bytes, warning };
}

/** Whether a converter result is the PNG YourMac stores: 512 x 512, 8-bit RGBA, at most 4 MiB. */
function checkOutputPng(buf, size = LIMITS.outSize) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length <= LIMITS.outPngBytes &&
    buf.length > 33 &&
    isPng(buf) &&
    buf.toString('latin1', 12, 16) === 'IHDR' &&
    buf.readUInt32BE(16) === size &&
    buf.readUInt32BE(20) === size &&
    buf[24] === 8 &&
    buf[25] === 6
  );
}

// ------------------------------------------------------------------ ZIP

const zipError = (msg) => Object.assign(new Error(msg), { code: 'YOURMAC_ZIP' });

/** A name inside an archive or folder that is safe to match on: relative, no '..', no drive, no hidden or macOS metadata parts. */
function usableEntryName(name) {
  if (!name || name.length > 1024 || /[\u0000-\u001f]/.test(name)) return false;
  if (name.startsWith('/') || /^[a-z]:/i.test(name)) return false;
  const parts = name.split('/');
  return !parts.some((p) => p === '..' || p === '.' || p === '' || p.startsWith('.') || p === '__MACOSX');
}

/**
 * Lists and inflates the entries of a ZIP archive held in memory:
 * [{ name, data }]. `want(name, size)` picks the entries to inflate. Folders
 * and unusable names are skipped. Refuses ZIP64, encryption, methods other
 * than store (0) and deflate (8), more than 2000 entries, an entry over 16 MiB
 * and more than 300 MiB in all. Inflation stops at the size the directory
 * declares, so a bomb that lies about its size fails early.
 */
function readZip(buf, { want = () => true } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw zipError('This isn’t a zip file.');
  if (buf.length > LIMITS.zipBytes) throw zipError('The zip file is larger than 200 MB.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw zipError('This isn’t a zip file.');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw zipError('This zip file uses ZIP64, which YourMac can’t read. Use a smaller zip or a folder.');
  if (count > LIMITS.zipEntries) throw zipError(`The zip file holds more than ${LIMITS.zipEntries} files.`);
  if (cdOffset + cdSize > eocd) throw zipError('The zip file is damaged.');
  const out = [];
  let total = 0;
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) throw zipError('The zip file is damaged.');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    if (p + 46 + nlen > eocd) throw zipError('The zip file is damaged.');
    const rawName = buf.subarray(p + 46, p + 46 + nlen);
    // Bit 11: UTF-8 names; otherwise CP437 (read as latin1, which is right for ASCII names).
    const name = (flags & 0x800 ? rawName.toString('utf8') : rawName.toString('latin1')).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue; // a folder
    if (!usableEntryName(name) || !want(name, usize)) continue;
    if (flags & 0x1) throw zipError(`“${name}” in the zip file is password-protected.`);
    if (method !== 0 && method !== 8) throw zipError(`“${name}” in the zip file uses a compression method YourMac can’t read. Zip it again with the standard method.`);
    if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff) throw zipError('This zip file uses ZIP64, which YourMac can’t read. Use a smaller zip or a folder.');
    if (usize > LIMITS.zipEntryBytes) throw zipError(`“${name}” in the zip file is larger than 16 MB.`);
    total += usize;
    if (total > LIMITS.zipTotalBytes) throw zipError('The zip file unpacks to more than 300 MB.');
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw zipError('The zip file is damaged.');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    if (start + csize > buf.length) throw zipError('The zip file is damaged.');
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) {
      data = Buffer.from(raw);
    } else {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) throw zipError(`“${name}” in the zip file unpacks to more than it says. The zip file may be damaged or harmful.`);
        throw zipError(`“${name}” in the zip file is damaged.`);
      }
    }
    if (data.length !== usize || zlib.crc32(data) !== crc) throw zipError(`“${name}” in the zip file is damaged.`);
    out.push({ name, data });
  }
  return out;
}

/** A stored (uncompressed) ZIP with UTF-8 names: [{ name, data }] -> Buffer. PNGs are compressed already. */
function writeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const n = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x800, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10); // time
    lh.writeUInt16LE(0x21, 12); // 1980-01-01
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Drops a folder that every name shares ("My Pack/a.png", "My Pack/b.png" -> "a.png", "b.png"). */
function stripCommonRoot(names) {
  if (!names.length) return { root: '', names: [] };
  const first = names[0].split('/');
  if (first.length < 2) return { root: '', names: [...names] };
  const root = first[0];
  if (!names.every((n) => n.startsWith(`${root}/`))) return { root: '', names: [...names] };
  return { root, names: names.map((n) => n.slice(root.length + 1)) };
}

// ------------------------------------------------------------------ names and ids

/** How app names are compared: NFKC, trimmed, lower case, runs of spaces as one. */
const cleanName = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** A file name's stem as a name to match: "Icons/Google  Chrome.PNG" -> "google chrome". */
const stemOf = (file) => cleanName(String(file).split('/').pop().replace(/\.[a-z0-9]{1,5}$/i, ''));

/** "Soft Glass!" -> "soft-glass". Plain ASCII letters, digits and single hyphens. */
function slug(label, max = 41) {
  const s = String(label ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s;
}

const PACK_ID = /^[a-z0-9-]{1,48}$/;
const HASH40 = /^[a-f0-9]{40}$/;
const HASH64 = /^[a-f0-9]{64}$/;
const validPackId = (id) => typeof id === 'string' && PACK_ID.test(id) && !id.startsWith('-') && !id.endsWith('-');

/** A pack's id: slug of its name, "-", and 6 hex characters of its content hash. */
function packId(name, contentHash) {
  if (typeof contentHash !== 'string' || !/^[a-f0-9]{6,}$/.test(contentHash)) throw new Error('bad content hash');
  return `${slug(name) || 'pack'}-${contentHash.slice(0, 6)}`;
}

/** sha256 over the names and contents of a pack's files, independent of their order. */
function contentHash(files) {
  const lines = files
    .map((f) => `${f.name}\u0000${crypto.createHash('sha256').update(f.data).digest('hex')}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(lines).digest('hex');
}

/**
 * Keys that say which app a custom icon is for (the renderer builds them in
 * src/icons/custom/subject.ts; the main process checks them again here):
 *   app:<id>  aumid:<app id, lower case>  exe:<program path, lower case>  name:<clean name>
 */
function validOverrideKey(key, platform = process.platform) {
  if (typeof key !== 'string' || key.length > 1100) return false;
  if (/^app:[a-z][a-z0-9-]{0,39}$/.test(key)) return true;
  if (key.startsWith('aumid:')) {
    const id = key.slice(6);
    return (
      id.length > 0 && id.length <= 1024 && id === id.toLowerCase() && !/[\u0000-\u001f\u007f"/]/.test(id) && !/^[\s\\-]/.test(id) && !id.split('\\').some((p) => p.trim() === '..')
    );
  }
  if (key.startsWith('exe:')) {
    if (key !== key.toLowerCase()) return false;
    return platform === 'win32' ? /^exe:([a-z]:\\|\\\\)[^\u0000-\u001f"<>|?*]{1,1024}\.exe$/.test(key) : /^exe:\/[^\u0000-\u001f]{1,1024}$/.test(key);
  }
  if (key.startsWith('name:')) {
    const n = key.slice(5);
    return n.length >= 1 && n.length <= 200 && n === cleanName(n);
  }
  return false;
}

// ------------------------------------------------------------------ pack manifests

const FORMAT = 'yourmac-pack';
const ICON_PACK_FORMAT = 'yourmac-icon-pack';
const MANIFEST_NAMES = ['pack.json', 'icon-pack.json'];
const MATCH_KEYS = ['aumid', 'exe', 'name', 'app'];
const VARIANT_LOOKS = ['dark', 'clear', 'tinted'];

/** The 17 pointer roles, in the order Windows lists them (HKCU\Control Panel\Cursors). */
const POINTER_ROLES = ['Arrow', 'Help', 'AppStarting', 'Wait', 'Crosshair', 'IBeam', 'NWPen', 'No', 'SizeNS', 'SizeWE', 'SizeNWSE', 'SizeNESW', 'SizeAll', 'UpArrow', 'Hand', 'Pin', 'Person'];
const ROLE_BY_LOWER = new Map(POINTER_ROLES.map((r) => [r.toLowerCase(), r]));

const text = (v, max) => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : undefined;
};

/** A relative POSIX path inside the pack: no '..', no leading '/', no drive letter. */
const safeRel = (p) => typeof p === 'string' && p.length <= 1024 && usableEntryName(p.replace(/\\/g, '/'));

/** Finds a file of the pack by the path a manifest gives (exact first, then ignoring case). */
function lookup(fileSet, p) {
  if (!safeRel(p)) return null;
  const rel = p.replace(/\\/g, '/');
  if (fileSet.has(rel)) return rel;
  const lower = rel.toLowerCase();
  for (const f of fileSet) if (f.toLowerCase() === lower) return f;
  return null;
}

function matchList(v) {
  const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  return list
    .slice(0, 16)
    .map((s) => cleanName(s).slice(0, 260))
    .filter(Boolean);
}

/** Filename matching: a picture named after an app ("Google Chrome.png", "chrome.png", "finder.png", "MSEdge.png"). */
function filenameEntry(file) {
  const stem = stemOf(file);
  if (!stem) return null;
  return { match: { aumid: [stem], exe: [`${stem}.exe`], name: [stem], app: [stem] }, literal: true, file };
}

/**
 * The icons section (docs/packs.md): { looks, filenameMatching, entries: [{ match, file, variants?, literal? }] }
 * -> { looks, entries, skipped }. `fileSet` holds the pack's files; `exclude`
 * holds files another section uses (pointer pictures), kept out of filename matching.
 */
function normaliseIcons(section, fileSet, exclude = new Set()) {
  const skipped = [];
  const s = section && typeof section === 'object' && !Array.isArray(section) ? section : {};
  const looks = s.looks === 'follow' ? 'follow' : 'keep';
  const hasEntries = Array.isArray(s.entries);
  const filenameMatching = typeof s.filenameMatching === 'boolean' ? s.filenameMatching : !hasEntries;
  const entries = [];
  const used = new Set();
  if (hasEntries) {
    if (s.entries.length > LIMITS.manifestEntries) throw new Error(`The pack lists more than ${LIMITS.manifestEntries} icons.`);
    s.entries.forEach((raw, i) => {
      const label = raw && typeof raw.file === 'string' ? raw.file : `entry ${i + 1}`;
      if (!raw || typeof raw !== 'object') return void skipped.push({ file: label, reason: 'not an entry' });
      const match = {};
      const m = raw.match && typeof raw.match === 'object' ? raw.match : {};
      for (const k of MATCH_KEYS) {
        const list = matchList(m[k]);
        if (list.length) match[k] = list;
      }
      if (!Object.keys(match).length) return void skipped.push({ file: label, reason: 'it says no app to match (aumid, exe, name or app)' });
      const file = lookup(fileSet, raw.file);
      if (!file) return void skipped.push({ file: label, reason: safeRel(raw.file) ? 'the file isn’t in the pack' : 'the path isn’t allowed' });
      if (!IMAGE_EXT.has(extOf(file))) return void skipped.push({ file: label, reason: 'it isn’t a picture file' });
      const entry = { match, file };
      if (raw.literal === true) entry.literal = true;
      if (raw.variants && typeof raw.variants === 'object') {
        const variants = {};
        for (const look of VARIANT_LOOKS) {
          if (raw.variants[look] === undefined) continue;
          const v = lookup(fileSet, raw.variants[look]);
          if (v && IMAGE_EXT.has(extOf(v))) variants[look] = v;
          else skipped.push({ file: String(raw.variants[look]), reason: `the ${look} variant file isn’t in the pack` });
        }
        if (Object.keys(variants).length) entry.variants = variants;
      }
      entries.push(entry);
      used.add(file);
      for (const v of Object.values(entry.variants || {})) used.add(v);
    });
  }
  if (filenameMatching) {
    const files = [...fileSet].filter((f) => IMAGE_EXT.has(extOf(f)) && !used.has(f) && !exclude.has(f) && f.split('/').length <= LIMITS.folderDepth + 1).sort();
    for (const f of files) {
      if (entries.length >= LIMITS.manifestEntries) break;
      const e = filenameEntry(f);
      if (e) entries.push(e);
    }
  }
  return { looks, entries, skipped };
}

// Pointer file names -> roles, for a folder of .cur/.ani files with no pack.json.
// The first 17 rules are the ones in the pointer spec; "diagonal resize 1/2",
// "vertical", "horizontal" and "location" are the names Windows' Mouse
// Properties list uses, in the same order as the registry roles.
const POINTER_NAME_RULES = [
  ['Person', /\bperson\b/],
  ['Pin', /\b(pin|location)\b/],
  ['SizeNWSE', /\b(nwse|dgn1|diagonal( resize)? 1)\b/],
  ['SizeNESW', /\b(nesw|dgn2|diagonal( resize)? 2)\b/],
  ['SizeNS', /\b(ns|vert\w*)\b/],
  ['SizeWE', /\b(ew|we|horz|horiz\w*)\b/],
  ['SizeAll', /\bmove\b/],
  ['UpArrow', /\b(up|uparrow|alternate)\b/],
  ['Hand', /\b(link|hand)\b/],
  ['AppStarting', /\b(working|appstart\w*)\b/],
  ['Wait', /\b(busy|wait)\b/],
  ['Help', /\bhelp\w*\b/],
  ['Crosshair', /\b(cross\w*|precision)\b/],
  ['IBeam', /\b(text|beam|ibeam)\b/],
  ['NWPen', /\b(pen|handwriting)\b/],
  ['No', /\b(unavail\w*|no)\b/],
  ['Arrow', /\b(arrow|normal)\b/],
];

/** The role a pointer file is for, from its name ("aero_busy.ani" -> "Wait"), or null. */
function pointerRoleOf(file) {
  const stem = String(file)
    .split('/')
    .pop()
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (ROLE_BY_LOWER.has(stem.replace(/ /g, ''))) return ROLE_BY_LOWER.get(stem.replace(/ /g, ''));
  for (const [role, re] of POINTER_NAME_RULES) if (re.test(stem)) return role;
  return null;
}

/** Roles for a plain folder of .cur/.ani files: { roles, skipped }. Shorter names win ("aero_arrow.cur" before "aero_arrow_xl.cur"). */
function autoMapPointers(files) {
  const roles = {};
  const skipped = [];
  const list = [...files].filter((f) => POINTER_EXT.has(extOf(f))).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  for (const f of list) {
    const role = pointerRoleOf(f);
    if (!role) skipped.push({ file: f, reason: 'its name doesn’t say which pointer it is' });
    else if (roles[role]) skipped.push({ file: f, reason: `“${roles[role]}” is already used for ${role}` });
    else roles[role] = f;
  }
  return { roles, skipped };
}

const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * The pointers section: { roles: { Arrow: "arrow.cur", Hand: { png: [...], hotspot, grid }, AppStarting: { frames: [...], jiffies, hotspot, grid } }, fallback }
 * -> { roles, fallback, skipped }. File names are replaced by the pack's own names for them.
 */
function normalisePointers(section, fileSet) {
  const skipped = [];
  const s = section && typeof section === 'object' && !Array.isArray(section) ? section : {};
  const fallback = s.fallback === 'windows' ? 'windows' : 'yourmac';
  const roles = {};
  const src = s.roles && typeof s.roles === 'object' && !Array.isArray(s.roles) ? s.roles : {};
  for (const [key, spec] of Object.entries(src)) {
    const role = ROLE_BY_LOWER.get(String(key).toLowerCase());
    if (!role) {
      skipped.push({ file: String(key), reason: 'not a Windows pointer role' });
      continue;
    }
    if (typeof spec === 'string') {
      const f = lookup(fileSet, spec);
      if (!f || !POINTER_EXT.has(extOf(f))) skipped.push({ file: spec, reason: f ? 'a pointer file must be .cur or .ani' : 'the file isn’t in the pack' });
      else roles[role] = f;
      continue;
    }
    if (!spec || typeof spec !== 'object') {
      skipped.push({ file: role, reason: 'not a pointer' });
      continue;
    }
    // The same rules as the helper's parser (native/helper/src/cursors/pack.rs): grid is optional
    // (the first picture's width), the hotspot defaults to [0, 0] and lies inside the grid.
    const grid = spec.grid === undefined || spec.grid === null ? undefined : spec.grid;
    const hot = spec.hotspot === undefined || spec.hotspot === null ? [0, 0] : spec.hotspot;
    if (
      (grid !== undefined && !intIn(grid, 1, 256)) ||
      !Array.isArray(hot) ||
      hot.length !== 2 ||
      !intIn(hot[0], 0, (grid ?? 256) - 1) ||
      !intIn(hot[1], 0, (grid ?? 256) - 1)
    ) {
      skipped.push({ file: role, reason: 'its hotspot or grid isn’t valid' });
      continue;
    }
    const pick = (list, max) => {
      if (!Array.isArray(list) || !list.length || list.length > max) return null;
      const out = [];
      for (const p of list) {
        const f = lookup(fileSet, p);
        if (!f || extOf(f) !== 'png') return null;
        out.push(f);
      }
      return out;
    };
    const place = (o) => {
      o.hotspot = [hot[0], hot[1]];
      if (grid !== undefined) o.grid = grid;
      return o;
    };
    if (spec.png !== undefined) {
      const png = pick(spec.png, LIMITS.pointerPngSizes);
      if (!png) skipped.push({ file: role, reason: `its PNG files are missing, not PNG, or more than ${LIMITS.pointerPngSizes}` });
      else roles[role] = place({ png });
    } else if (spec.frames !== undefined) {
      const frames = pick(spec.frames, LIMITS.aniFrames);
      const jiffies = spec.jiffies === undefined || spec.jiffies === null ? undefined : spec.jiffies;
      if (!frames || (jiffies !== undefined && !intIn(jiffies, 1, 600))) skipped.push({ file: role, reason: 'its frames are missing, not PNG, more than 256, or the speed isn’t valid' });
      else roles[role] = place(jiffies === undefined ? { frames } : { frames, jiffies });
    } else {
      skipped.push({ file: role, reason: 'it names no file' });
    }
  }
  return { roles, fallback, skipped };
}

/** Every file a pointers section uses. */
function pointerFiles(roles) {
  const out = new Set();
  for (const spec of Object.values(roles || {})) {
    if (typeof spec === 'string') out.add(spec);
    else for (const f of [...(spec.png || []), ...(spec.frames || [])]) out.add(f);
  }
  return out;
}

/** Parses manifest text (at most 256 KiB of JSON). */
function parseManifestText(buf) {
  if (buf.length > LIMITS.manifestBytes) throw new Error('The pack’s pack.json is larger than 256 KB.');
  let json;
  try {
    json = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The pack’s pack.json isn’t valid JSON.');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('The pack’s pack.json isn’t a pack description.');
  return json;
}

/** The manifest file at the root of a pack's (root-stripped) file list, if any. */
function findManifest(names) {
  for (const want of MANIFEST_NAMES) {
    const hit = names.find((n) => n.toLowerCase() === want);
    if (hit) return hit;
  }
  return null;
}

/**
 * Reads a pack: every form docs/packs.md accepts becomes one plan.
 *   names       the pack's files, relative POSIX paths with the common root folder removed
 *   manifest    the bytes of findManifest(names), or null
 *   sourceName  the folder or zip name (the pack's name when nothing else names it)
 * Returns { name, author?, license?, homepage?, description?, licenseFile?,
 *           icons?: { looks, entries }, pointers?: { roles, fallback }, windowButtons?,
 *           skipped: [{file, reason}], warnings: [string] }.
 * Throws a readable error when nothing in it can be used.
 */
function planPack({ names, manifest, sourceName }) {
  const fileSet = new Set(names.filter((n) => usableEntryName(n)));
  const skipped = [];
  const warnings = [];
  const plan = { name: text(sourceName, 80) || 'My Pack', skipped, warnings };
  let iconsSrc = null;
  let pointersSrc = null;
  if (manifest) {
    const json = parseManifestText(manifest);
    if (json.format === FORMAT) {
      if (json.version !== 1) throw new Error(Number(json.version) > 1 ? 'This pack was made for a newer version of YourMac.' : 'The pack’s pack.json has no valid version.');
      iconsSrc = json.icons !== undefined ? json.icons : null;
      pointersSrc = json.pointers !== undefined ? json.pointers : null;
      if (json.windowButtons !== undefined) {
        plan.windowButtons = json.windowButtons;
        warnings.push('The pack has window buttons, which YourMac doesn’t support yet. They are kept but not used.');
      }
    } else if (json.format === ICON_PACK_FORMAT) {
      // The icon-pack.json form.
      if (json.version !== 1) throw new Error(Number(json.version) > 1 ? 'This icon pack was made for a newer version of YourMac.' : 'The icon pack has no valid version.');
      iconsSrc = { looks: json.looks, filenameMatching: json.filenameMatching, entries: json.entries };
    } else if (json.type === 'pointers') {
      // The pointer-pack form.
      pointersSrc = { roles: json.roles, fallback: json.fallback };
    } else {
      throw new Error('The pack’s pack.json isn’t a YourMac pack (it needs "format": "yourmac-pack").');
    }
    const name = text(json.name, 80);
    if (!name) throw new Error('The pack’s pack.json needs a name.');
    plan.name = name;
    for (const [k, max] of [
      ['author', 80],
      ['license', 80],
      ['description', 500],
    ]) {
      const v = text(json[k], max);
      if (v) plan[k] = v;
    }
    if (typeof json.homepage === 'string' && /^https?:\/\/[^\s]{1,300}$/i.test(json.homepage)) plan.homepage = json.homepage;
    if (json.licenseFile !== undefined) {
      const f = lookup(fileSet, json.licenseFile);
      if (f) plan.licenseFile = f;
      else warnings.push('The licence file the pack names isn’t in it.');
    }
  } else {
    // A plain folder: pictures are icons named after apps, .cur/.ani files are pointers named after their role.
    const hasImages = [...fileSet].some((f) => IMAGE_EXT.has(extOf(f)));
    const hasPointers = [...fileSet].some((f) => POINTER_EXT.has(extOf(f)));
    if (hasImages) iconsSrc = {};
    if (hasPointers) {
      const auto = autoMapPointers(fileSet);
      skipped.push(...auto.skipped);
      pointersSrc = { roles: auto.roles, fallback: 'yourmac' };
    }
    const lic = [...fileSet].find((f) => !f.includes('/') && /^(licen[cs]e|copying)(\.(txt|md))?$/i.test(f));
    if (lic) plan.licenseFile = lic;
  }
  if (pointersSrc) {
    const p = normalisePointers(pointersSrc, fileSet);
    skipped.push(...p.skipped);
    if (Object.keys(p.roles).length) plan.pointers = { roles: p.roles, fallback: p.fallback };
  }
  if (iconsSrc) {
    const i = normaliseIcons(iconsSrc, fileSet, plan.pointers ? pointerFiles(plan.pointers.roles) : new Set());
    skipped.push(...i.skipped);
    if (i.entries.length) plan.icons = { looks: i.looks, entries: i.entries };
  }
  if (!plan.icons && !plan.pointers) {
    if (plan.windowButtons !== undefined) throw new Error('The pack has only window buttons, which YourMac doesn’t support yet.');
    throw new Error('The pack has no icons or pointers YourMac can use. Icons are PNG, JPEG, WebP, SVG, ICO or ICNS files; pointers are .cur or .ani files.');
  }
  return plan;
}

// ------------------------------------------------------------------ pointer files

/** Structural check of a .cur file (ICO container, type 2). Throws a readable error. */
function checkCur(buf, what = 'The pointer file') {
  if (buf.length < 22 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 2) throw new Error(`${what} isn’t a .cur file.`);
  const n = buf.readUInt16LE(4);
  if (n < 1 || n > LIMITS.pointerImages) throw new Error(`${what} holds ${n} pictures; a pointer holds 1 to ${LIMITS.pointerImages}.`);
  let entries;
  try {
    entries = icoEntries(buf);
  } catch {
    throw new Error(`${what} is damaged.`);
  }
  for (const e of entries) if (e.w > LIMITS.pointerSide || e.h > LIMITS.pointerSide) throw new Error(`${what} is too large.`);
  return entries;
}

/** Walks the chunks of a RIFF body: [{ id, start, size }]. */
function riffChunks(buf, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (p + 8 + size > end) throw new Error('chunk out of bounds');
    out.push({ id, start: p + 8, size });
    p += 8 + size + (size & 1);
  }
  return out;
}

/** Structural check of an .ani file (RIFF "ACON"): anih present, 1 to 256 frames, each a valid cursor or icon. */
function checkAni(buf, what = 'The pointer file') {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'ACON') throw new Error(`${what} isn’t an .ani file.`);
  const end = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  let chunks;
  try {
    chunks = riffChunks(buf, 12, end);
  } catch {
    throw new Error(`${what} is damaged.`);
  }
  const anih = chunks.find((c) => c.id === 'anih');
  if (!anih || anih.size < 36) throw new Error(`${what} has no animation header.`);
  const nFrames = buf.readUInt32LE(anih.start + 4);
  const flags = buf.readUInt32LE(anih.start + 32);
  if (nFrames < 1 || nFrames > LIMITS.aniFrames) throw new Error(`${what} has ${nFrames} frames; at most ${LIMITS.aniFrames} are allowed.`);
  if (!(flags & 1)) throw new Error(`${what} stores raw frames, which YourMac doesn’t accept.`);
  const list = chunks.find((c) => c.id === 'LIST' && c.size >= 4 && buf.toString('latin1', c.start, c.start + 4) === 'fram');
  if (!list) throw new Error(`${what} has no frames.`);
  let icons;
  try {
    icons = riffChunks(buf, list.start + 4, list.start + list.size).filter((c) => c.id === 'icon');
  } catch {
    throw new Error(`${what} is damaged.`);
  }
  if (icons.length < 1 || icons.length > LIMITS.aniFrames) throw new Error(`${what} has ${icons.length} frames; a pointer has 1 to ${LIMITS.aniFrames}.`);
  for (const c of icons) {
    const frame = buf.subarray(c.start, c.start + c.size);
    const type = frame.length >= 4 ? frame.readUInt16LE(2) : 0;
    if (type === 1) {
      try {
        icoEntries(frame);
      } catch {
        throw new Error(`${what} has a damaged frame.`);
      }
    } else checkCur(frame, `A frame of ${what.toLowerCase()}`);
  }
  return { frames: icons.length };
}

/** Checks one file a pointers section uses. Throws a readable error. */
function checkPointerFile(name, buf) {
  const what = `“${name}”`;
  if (buf.length > LIMITS.pointerBytes) throw new Error(`${what} is larger than 8 MB.`);
  const ext = extOf(name);
  if (ext === 'cur') return void checkCur(buf, what);
  if (ext === 'ani') return void checkAni(buf, what);
  if (ext === 'png') {
    const size = isPng(buf) ? headerSize(buf, 'png') : null;
    if (!size) throw new Error(`${what} isn’t a PNG file.`);
    if (size.w !== size.h || size.w < 1 || size.w > LIMITS.pointerSide) throw new Error(`${what} must be square and at most ${LIMITS.pointerSide} pixels on a side.`);
    return;
  }
  throw new Error(`${what} isn’t a pointer file.`);
}

/** A name for a copied pointer file at the pack's top level: letters, digits, '.', '_' and '-', unique. */
function safeFileName(name, taken) {
  const ext = extOf(name);
  const base =
    String(name)
      .split('/')
      .pop()
      .replace(/\.[a-z0-9]{1,5}$/i, '')
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^[._-]+/, '')
      .slice(0, 60) || 'pointer';
  let candidate = `${base}.${ext}`;
  for (let i = 2; taken.has(candidate.toLowerCase()) || /^(pack\.json|yourmac-import\.json|license\.txt)$/i.test(candidate); i++) candidate = `${base}-${i}.${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

module.exports = {
  LIMITS,
  IMAGE_EXT,
  POINTER_EXT,
  POINTER_ROLES,
  FORMAT,
  MIME,
  extOf,
  sniff,
  svgProblem,
  headerSize,
  checkSize,
  icoEntries,
  pickIcoPng,
  pickIcnsPng,
  prepareImage,
  checkOutputPng,
  usableEntryName,
  readZip,
  writeZip,
  stripCommonRoot,
  cleanName,
  stemOf,
  slug,
  packId,
  contentHash,
  validPackId,
  HASH40,
  HASH64,
  validOverrideKey,
  findManifest,
  parseManifestText,
  normaliseIcons,
  normalisePointers,
  pointerFiles,
  pointerRoleOf,
  autoMapPointers,
  planPack,
  checkCur,
  checkAni,
  checkPointerFile,
  safeFileName,
};
