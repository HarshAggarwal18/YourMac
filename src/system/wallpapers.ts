import { get, set } from 'idb-keyval';

export interface Wallpaper {
  id: string;
  name: string;
  /** CSS background for light appearance. */
  css: string;
  /** Optional CSS for dark appearance (a dynamic wallpaper). */
  darkCss?: string;
  /** Menu bar text is white over this wallpaper. */
  darkTop: boolean;
  /** Dominant colour, used by the Wallpaper theme. */
  tint: string;
}

const file = (name: string) => `url("./wallpapers/${name}") center / cover no-repeat`;

export const WALLPAPERS: Wallpaper[] = [
  {
    id: 'headlands',
    name: 'Headlands',
    css: file('headlands.svg'),
    darkCss: `linear-gradient(rgba(8, 6, 40, 0.5), rgba(8, 6, 40, 0.42)), ${file('headlands.svg')}`,
    darkTop: true,
    tint: '#7d72e6',
  },
  { id: 'dunes', name: 'Dunes', css: file('dunes.svg'), darkTop: true, tint: '#d77f92' },
  { id: 'lagoon', name: 'Lagoon', css: file('lagoon.svg'), darkTop: true, tint: '#2aa1d6' },
  { id: 'meadow', name: 'Meadow', css: file('meadow.svg'), darkTop: true, tint: '#7cbf62' },
  { id: 'nightfall', name: 'Nightfall', css: file('nightfall.svg'), darkTop: true, tint: '#4b3a8a' },
  {
    id: 'aurora',
    name: 'Aurora',
    css: 'radial-gradient(120% 80% at 20% 10%, #7ef0c9 0%, transparent 50%), radial-gradient(90% 70% at 85% 30%, #8a7dff 0%, transparent 55%), radial-gradient(100% 90% at 50% 100%, #ff7eb6 0%, transparent 60%), linear-gradient(160deg, #1b2a6b, #3b1d6e)',
    darkTop: true,
    tint: '#6f5bd0',
  },
  {
    id: 'sky',
    name: 'Sky Blue',
    css: 'radial-gradient(140% 100% at 50% 0%, #bfe3ff 0%, #5aa9f5 45%, #1d5fd1 100%)',
    darkTop: true,
    tint: '#3b8be8',
  },
  { id: 'graphite', name: 'Graphite', css: 'radial-gradient(130% 110% at 50% 0%, #6b6b70 0%, #2f2f33 55%, #161618 100%)', darkTop: true, tint: '#55555c' },
  { id: 'silver', name: 'Silver', css: 'linear-gradient(180deg, #f4f4f6 0%, #d6d8de 100%)', darkTop: false, tint: '#c8cbd4' },
];

export function wallpaperById(id: string): Wallpaper {
  return WALLPAPERS.find((w) => w.id === id) ?? WALLPAPERS[0];
}

/** Shown for a custom photo while it is still being read from IndexedDB, instead of another wallpaper. */
export const WALLPAPER_LOADING = '#1c1c1e';

/**
 * The CSS background of the desktop picture, the one source for every place
 * that shows it (desktop, lock screen, Launchpad, Mission Control).
 *
 * `custom` is the custom photo's data URL: undefined while it is still being
 * read, null when none is stored (then the default wallpaper shows). A
 * wallpaper with a dark variant follows the appearance. wallpaperById alone
 * is not enough: it knows nothing of the custom photo and falls back to the
 * first wallpaper.
 */
export function wallpaperBackground(id: string, theme: 'light' | 'dark', custom: string | null | undefined): string {
  if (id === 'custom') {
    if (custom) return `url("${custom}") center / cover no-repeat`;
    if (custom === undefined) return WALLPAPER_LOADING;
  }
  const wp = wallpaperById(id);
  return theme === 'dark' && wp.darkCss ? wp.darkCss : wp.css;
}

/**
 * Splits a CSS background value into its layers at top-level commas (not the
 * ones inside gradients or url()). Quoted URLs are skipped in one step, so a
 * photo's data URL of several megabytes costs little.
 */
export function backgroundLayers(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end < 0) break;
      i = end;
    } else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) {
      out.push(css.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(css.slice(start).trim());
  return out.filter(Boolean);
}

/** The picture in a background value: which layer it is and its URL. Null for pure gradients and colours. */
export function backgroundImage(css: string): { layer: number; url: string } | null {
  const layers = backgroundLayers(css);
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (!l.startsWith('url(')) continue;
    let rest = l.slice(4).trimStart();
    const q = rest[0] === '"' || rest[0] === "'" ? rest[0] : '';
    if (q) {
      const end = rest.indexOf(q, 1);
      if (end < 0) continue;
      return { layer: i, url: rest.slice(1, end) };
    }
    const end = rest.indexOf(')');
    if (end < 0) continue;
    rest = rest.slice(0, end).trim();
    if (rest) return { layer: i, url: rest };
  }
  return null;
}

/** The same background with one layer replaced by a picture that fills the screen (the pre-blurred copy). */
export function replaceBackgroundImage(css: string, layer: number, url: string): string {
  const layers = backgroundLayers(css);
  if (layer < 0 || layer >= layers.length) return css;
  layers[layer] = `url("${url}") center / cover no-repeat`;
  return layers.join(', ');
}

export interface BlurPlan {
  /** The blurred bitmap, a fraction of the screen's size; CSS scales it up, which only smooths it further. */
  w: number;
  h: number;
  /** Blur radius in bitmap pixels: a 28th of the screen's long edge once scaled up (about 70 px on a 1920 px screen). */
  radius: number;
  /** The picture's edge is copied outward this far before blurring, so the edges do not darken. */
  pad: number;
  /** Where the picture goes on the padded canvas: centred and covering w × h, like background-size: cover. */
  draw: { x: number; y: number; w: number; h: number };
}

/** The long edge of the blurred bitmap, in pixels. */
export const BLUR_LONG_EDGE = 384;

/** How to draw a picture of imgW × imgH blurred behind a screen of screenW × screenH. Null if a size is unusable. */
export function blurPlan(imgW: number, imgH: number, screenW: number, screenH: number): BlurPlan | null {
  const ok = (n: number) => Number.isFinite(n) && n > 0;
  if (!ok(screenW) || !ok(screenH)) return null;
  const k = Math.min(1, BLUR_LONG_EDGE / Math.max(screenW, screenH));
  const w = Math.max(1, Math.round(screenW * k));
  const h = Math.max(1, Math.round(screenH * k));
  const radius = Math.max(2, Math.round(Math.max(w, h) / 28));
  const pad = radius * 3;
  // A picture with no size of its own (an SVG with only a viewBox) fills the screen as it is.
  const iw = ok(imgW) ? imgW : w;
  const ih = ok(imgH) ? imgH : h;
  const cover = Math.max(w / iw, h / ih);
  const dw = iw * cover;
  const dh = ih * cover;
  return { w, h, radius, pad, draw: { x: pad + (w - dw) / 2, y: pad + (h - dh) / 2, w: dw, h: dh } };
}

/** Custom wallpapers are stored as data URLs in IndexedDB. */
export async function loadCustomWallpaper(): Promise<string | undefined> {
  return get<string>('yourmac.wallpaper.custom');
}
export async function saveCustomWallpaper(dataUrl: string) {
  await set('yourmac.wallpaper.custom', dataUrl);
  window.dispatchEvent(new Event('yourmac:wallpaper'));
}

/** Average luminance of the top strip of an image, for menu bar contrast. */
export function topLuminance(src: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 4;
      const ctx = c.getContext('2d');
      if (!ctx) return resolve(0.4);
      ctx.drawImage(img, 0, 0, img.width, img.height * 0.04, 0, 0, 64, 4);
      const d = ctx.getImageData(0, 0, 64, 4).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      resolve(sum / (d.length / 4));
    };
    img.onerror = () => resolve(0.4);
    img.src = src;
  });
}

/** Average colour of an image as a hex string, for the Wallpaper theme. */
export function averageColor(src: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = 24;
      c.height = 16;
      const ctx = c.getContext('2d');
      if (!ctx) return resolve(undefined);
      ctx.drawImage(img, 0, 0, 24, 16);
      const d = ctx.getImageData(0, 0, 24, 16).data;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i];
        g += d[i + 1];
        b += d[i + 2];
      }
      const n = d.length / 4;
      const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, '0');
      resolve(`#${hex(r)}${hex(g)}${hex(b)}`);
    };
    img.onerror = () => resolve(undefined);
    img.src = src;
  });
}
