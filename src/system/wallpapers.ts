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
