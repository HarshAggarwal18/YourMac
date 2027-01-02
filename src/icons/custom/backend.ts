/**
 * Getting pictures in and saving which app uses which.
 *
 * Desktop app: everything goes to the main process (window.yourmac.icons),
 * which decodes pictures in a sandbox and stores them (electron/icons.cjs).
 * Browser build: pictures are converted on the page (the same code as the
 * desktop converter, electron/icon-raster.mjs) and kept in IndexedDB. Packs
 * need the desktop app.
 */
import { clear, createStore, del, get, set, type UseStore } from 'idb-keyval';
import { analyzeRgba, convertInPage } from '../../../electron/icon-raster.mjs';
import { native } from '../../system/native';
import { EMPTY_SNAPSHOT } from './resolve';
import { setSnapshot, useIcons } from './store';
import type { IconOverride, IconsSnapshot, ImportedIcon } from './types';
import { isIconHash } from './urls';

export const packsSupported = !!native?.packs;

// ------------------------------------------------------------------ browser build

const RULES = { visible: 16, corner: 8, opaque: 200 }; // electron/iconmeta.cjs
const SIZE = 512;
let idb: UseStore | null = null;
const store = () => (idb ??= createStore('yourmac-icons', 'images'));

interface BrowserIndex {
  version: 1;
  overrides: Record<string, IconOverride>;
}
interface StoredImage {
  png: Blob;
  m: string;
  srcW: number;
  srcH: number;
}

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A picture's MIME type from its first bytes (the browser decodes it in an <img>, where SVG scripts never run). */
function sniffMime(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 3) === 'GIF') return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  const head = new TextDecoder().decode(b.subarray(0, 4096)).replace(/^\uFEFF/, '');
  if (/^\s*(<\?xml[^>]*\?>)?\s*(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head) && !/<!DOCTYPE|<!ENTITY/i.test(head)) return 'image/svg+xml';
  return null;
}

const metaQuery = (m: { content: { x: number; y: number; w: number; h: number } | null; opaqueCorners: boolean }) =>
  `s=${SIZE}x${SIZE}&box=${m.content ? `${m.content.x},${m.content.y},${m.content.w},${m.content.h}` : 'none'}&oc=${m.opaqueCorners ? 1 : 0}`;

async function browserImport(bytes: Uint8Array): Promise<ImportedIcon> {
  if (bytes.length > 16 * 1024 * 1024) throw new Error('The picture is larger than 16 MB.');
  const mime = sniffMime(bytes);
  if (!mime) throw new Error('This file isn’t a picture YourMac can use. Use a PNG, JPEG, WebP, SVG or ICO file.');
  const r = await convertInPage(toBase64(bytes), mime, SIZE, RULES, analyzeRgba);
  if (!r.ok) throw new Error('The picture couldn’t be read. It may be damaged, or in a format this browser can’t show.');
  if (!r.meta.content) throw new Error('The picture is empty: every pixel of it is transparent.');
  const png = Uint8Array.from(atob(r.png), (c) => c.charCodeAt(0));
  const h = toHex(await crypto.subtle.digest('SHA-1', png));
  const m = metaQuery(r.meta);
  await set(`img:${h}`, { png: new Blob([png], { type: 'image/png' }), m, srcW: r.srcW, srcH: r.srcH } satisfies StoredImage, store());
  addBlobUrl(h, new Blob([png], { type: 'image/png' }));
  const out: ImportedIcon = { h, m, srcW: r.srcW, srcH: r.srcH };
  if (Math.max(r.srcW, r.srcH) < 128) out.warning = `The picture is only ${r.srcW} × ${r.srcH} pixels, so the icon may look blurry.`;
  return out;
}

function addBlobUrl(h: string, blob: Blob) {
  const urls = useIcons.getState().blobUrls;
  if (urls[h]) return;
  useIcons.getState().set({ blobUrls: { ...urls, [h]: URL.createObjectURL(blob) } });
}

async function browserIndex(): Promise<BrowserIndex> {
  const idx = (await get<BrowserIndex>('index', store()).catch(() => undefined)) ?? { version: 1, overrides: {} };
  return idx.version === 1 && idx.overrides ? idx : { version: 1, overrides: {} };
}

/** The browser build's snapshot, with each picture in a blob: URL. */
async function browserSnapshot(idx: BrowserIndex): Promise<IconsSnapshot> {
  const overrides: Record<string, IconOverride> = {};
  for (const [k, v] of Object.entries(idx.overrides)) {
    if ('default' in v) {
      overrides[k] = v;
      continue;
    }
    if (!isIconHash(v.h)) continue;
    const img = await get<StoredImage>(`img:${v.h}`, store()).catch(() => undefined);
    if (!img) continue;
    addBlobUrl(v.h, img.png);
    overrides[k] = { ...v, m: img.m };
  }
  return { version: 1, overrides, packs: [] };
}

if (!native?.icons && typeof indexedDB !== 'undefined') {
  void browserIndex()
    .then(browserSnapshot)
    .then(setSnapshot)
    .catch(() => undefined);
}

// ------------------------------------------------------------------ both

/** A picture dropped or pasted as a File: by its path when it comes from File Explorer, else by its bytes. */
export async function importFile(file: File): Promise<ImportedIcon> {
  if (native?.icons) {
    const p = native.fs.pathForFile(file);
    if (p) {
      try {
        return await native.icons.importImage({ path: p, name: file.name });
      } catch {
        /* fall back to the bytes */
      }
    }
    if (file.size > 16 * 1024 * 1024) throw new Error('The picture is larger than 16 MB.');
    return native.icons.importImage({ bytes: new Uint8Array(await file.arrayBuffer()), name: file.name });
  }
  return browserImport(new Uint8Array(await file.arrayBuffer()));
}

/** A picture already in YourMac (a Finder item dragged onto Get Info). Desktop app only. */
export async function importPath(path: string): Promise<ImportedIcon> {
  if (!native?.icons) throw new Error('Drag the picture from your computer instead.');
  return native.icons.importImage({ path });
}

/** "Change Icon…": the main process's file dialog, or a file input in the browser build. */
export async function pickImage(doc: Document = document): Promise<ImportedIcon | null> {
  if (native?.icons) return native.icons.pickImage();
  const file = await new Promise<File | null>((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/bmp,.ico';
    input.style.display = 'none';
    input.dataset.testid = 'icon-file-input';
    input.addEventListener('change', () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    doc.body.appendChild(input);
    input.click();
  });
  return file ? importFile(file) : null;
}

/** Paste: the clipboard's picture (Electron 45 has no clipboard.readImage, so the main process reads it with clipboard.read()). */
export async function pasteImage(): Promise<ImportedIcon | null> {
  if (native?.icons) return native.icons.fromClipboard();
  if (!navigator.clipboard?.read) return null;
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => /^image\/(png|jpeg|webp|gif|bmp|svg\+xml)$/.test(t));
    if (type) return browserImport(new Uint8Array(await (await item.getType(type)).arrayBuffer()));
  }
  return null;
}

/** Sets (hash), forces the default (ignore packs) or clears an app's icon. */
export async function setOverride(key: string, value: string | 'default' | null, label?: string): Promise<void> {
  if (native?.icons) {
    setSnapshot(await native.icons.setOverride(key, value, label));
    return;
  }
  const idx = await browserIndex();
  if (value === null) delete idx.overrides[key];
  else if (value === 'default') idx.overrides[key] = { default: true, label, at: Date.now() };
  else if (isIconHash(value)) idx.overrides[key] = { h: value, m: '', label, at: Date.now() };
  else throw new Error('That icon isn’t available any more.');
  await set('index', idx, store());
  setSnapshot(await browserSnapshot(idx));
}

/** "Reset All Custom Icons…" (packs stay) or, with packs, Erase All. */
export async function resetIcons(withPacks = false): Promise<void> {
  if (native?.icons) {
    setSnapshot(await native.icons.reset({ packs: withPacks }));
    return;
  }
  await clear(store()).catch(() => undefined);
  await del('index', store()).catch(() => undefined);
  setSnapshot(EMPTY_SNAPSHOT);
}

export async function setPackOrder(ids: string[]) {
  if (native?.icons) setSnapshot(await native.icons.setPackOrder(ids));
}

export async function setPackEnabled(id: string, on: boolean) {
  if (native?.icons) setSnapshot(await native.icons.setPackEnabled(id, on));
}
