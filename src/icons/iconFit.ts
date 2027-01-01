/**
 * How a Windows app's icon is drawn in the Dock, Launchpad and everywhere else
 * (NativeAppIcon in AppIcon.tsx), from what the main process measured in the
 * picture (electron/iconmeta.cjs; it travels in the icon URL's query):
 *
 * - "squircle": the icon brings its own square plate (all four corners are
 *   opaque). It fills the tile and is clipped to the squircle, like an icon
 *   made for a Mac.
 * - "full": a modern full-size icon with its own shape (its visible part is at
 *   least 96 px of 256). It is cropped to that part and drawn at 80% of the
 *   icon size with a soft shadow, with no plate behind it.
 * - "plate": a small legacy icon, or one nothing is known about (Start Menu
 *   shortcuts, program files): centred on a neutral tile so it does not look lost.
 */

export type IconFit = 'full' | 'plate' | 'squircle';

export interface IconBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface IconMeta {
  /** Size of the PNG in pixels. */
  width: number;
  height: number;
  /** Bounding box of the visible pixels (alpha >= 16); null for an empty picture. */
  content: IconBox | null;
  /** All four 8x8 corner blocks are (nearly) opaque: the icon is drawn on its own square plate. */
  opaqueCorners: boolean;
}

/** The visible part must be at least this share of the picture for "full" (96 px of 256). */
export const FULL_MIN = 96 / 256;
/** A "full" icon's longest side, as a share of the icon size. */
export const FULL_SIZE = 0.8;

const int = (s: string) => (/^\d{1,4}$/.test(s) ? Number(s) : NaN);

/** Reads "?s=256x256&box=12,10,232,236&oc=1" from an icon URL; null if it has none or it is malformed. */
export function parseIconMeta(src: string | undefined | null): IconMeta | null {
  if (!src) return null;
  const q = src.indexOf('?');
  if (q < 0 || src.startsWith('data:')) return null;
  const params = new URLSearchParams(src.slice(q + 1));
  const size = /^(\d{1,4})x(\d{1,4})$/.exec(params.get('s') ?? '');
  const box = params.get('box');
  const oc = params.get('oc');
  if (!size || box === null || (oc !== '0' && oc !== '1')) return null;
  const width = Number(size[1]);
  const height = Number(size[2]);
  if (!width || !height) return null;
  let content: IconBox | null = null;
  if (box !== 'none') {
    const [x, y, w, h] = box.split(',').map(int);
    if ([x, y, w, h].some((n) => !Number.isFinite(n)) || w < 1 || h < 1 || x + w > width || y + h > height) return null;
    content = { x, y, w, h };
  }
  return { width, height, content, opaqueCorners: oc === '1' };
}

/** The fit rule (see the top of this file). */
export function iconFitOf(meta: IconMeta | null): IconFit {
  if (!meta) return 'plate';
  if (meta.opaqueCorners) return 'squircle';
  if (meta.content && Math.max(meta.content.w, meta.content.h) >= FULL_MIN * Math.max(meta.width, meta.height)) return 'full';
  return 'plate';
}

/**
 * Where a "full" icon's visible part goes in a square of `size` units: its
 * longest side is 80% of the icon, centred on (cx, cy).
 */
export function fullIconPlacement(content: IconBox, size: number, cx = size / 2, cy = size / 2): IconBox {
  return placeContent(content, FULL_SIZE * size, cx, cy);
}

/** Scales a content box so its longest side is `longest` units, centred on (cx, cy). */
export function placeContent(content: IconBox, longest: number, cx: number, cy: number): IconBox {
  const k = longest / Math.max(content.w, content.h);
  const w = content.w * k;
  const h = content.h * k;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}
