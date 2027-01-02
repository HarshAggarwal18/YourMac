/**
 * The desktop picture for everything that shows it, and a blurred copy for
 * Launchpad.
 *
 * The custom photo is read from IndexedDB once and shared, so a view that
 * mounts later (Mission Control, Launchpad) shows it at once instead of the
 * first built-in wallpaper. The blurred copy is drawn once per picture and
 * screen size into a small bitmap that CSS scales up: no live blur runs under
 * Launchpad's animated icons. In shell mode a CSS backdrop-filter could not
 * blur other apps' windows anyway, and a Mac's Launchpad hides them behind the
 * blurred desktop picture.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useSettings } from '../system/settings';
import {
  backgroundImage,
  blurPlan,
  loadCustomWallpaper,
  replaceBackgroundImage,
  topLuminance,
  WALLPAPER_LOADING,
  wallpaperBackground,
  wallpaperById,
} from '../system/wallpapers';
import { useTheme } from './theme';
import { useScreen } from './useScreen';

// ------------------------------------------------------------ the custom photo

/** undefined: not read yet; null: none stored. */
const useCustomPhoto = create<{ url: string | null | undefined }>(() => ({ url: undefined }));

let watching = false;
function watchCustomPhoto() {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  const load = () =>
    void loadCustomWallpaper().then(
      (url) => useCustomPhoto.setState({ url: url ?? null }),
      () => useCustomPhoto.setState({ url: null }),
    );
  load();
  // saveCustomWallpaper announces a new photo (module code runs in one realm, also in shell mode).
  window.addEventListener('yourmac:wallpaper', load);
}

function useCustomPhotoUrl(id: string): string | null | undefined {
  const url = useCustomPhoto((s) => s.url);
  useEffect(() => {
    if (id === 'custom') watchCustomPhoto();
  }, [id]);
  return url;
}

/** The desktop picture as a CSS background, the same everywhere it is shown. */
export function useWallpaperBackground(): string {
  const id = useSettings((s) => s.wallpaper);
  const theme = useTheme();
  const custom = useCustomPhotoUrl(id);
  return wallpaperBackground(id, theme, custom);
}

// ------------------------------------------------------------ menu bar contrast

const luminance = new Map<string, Promise<number>>();

/** Whether the menu bar needs white text over the top of the desktop picture. */
export function useWallpaperDarkTop(): boolean {
  const id = useSettings((s) => s.wallpaper);
  const custom = useCustomPhotoUrl(id);
  const [measured, setMeasured] = useState<{ src: string; dark: boolean } | null>(null);
  useEffect(() => {
    if (id !== 'custom' || !custom) return;
    let live = true;
    let p = luminance.get(custom);
    if (!p) {
      luminance.clear(); // one photo at a time
      p = topLuminance(custom);
      luminance.set(custom, p);
    }
    void p.then((l) => live && setMeasured({ src: custom, dark: l < 0.6 }));
    return () => {
      live = false;
    };
  }, [id, custom]);
  if (id === 'custom') return custom && measured?.src === custom ? measured.dark : true;
  return wallpaperById(id).darkTop;
}

// ------------------------------------------------------------ the blurred copy

const MAX_CACHED = 3;
/** key -> the blurred background (null if it could not be drawn). */
const blurred = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

/**
 * Loads the picture. The load event rather than img.decode(): in shell mode
 * this runs in the hidden host page, where a load always completes.
 */
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('the picture could not be loaded'));
    img.src = url;
  });
}

/** Draws the picture blurred into a small bitmap, with its edges copied outward first. Null if the browser can't. */
async function drawBlurred(url: string, screenW: number, screenH: number): Promise<string | null> {
  const img = await loadImage(url);
  const plan = blurPlan(img.naturalWidth, img.naturalHeight, screenW, screenH);
  if (!plan) return null;
  const { w, h, pad, radius, draw } = plan;
  const padded = document.createElement('canvas');
  padded.width = w + pad * 2;
  padded.height = h + pad * 2;
  const pc = padded.getContext('2d');
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const oc = out.getContext('2d');
  if (!pc || !oc || typeof oc.filter !== 'string') return null;
  pc.imageSmoothingQuality = 'high';
  pc.save();
  pc.beginPath();
  pc.rect(pad, pad, w, h);
  pc.clip();
  pc.drawImage(img, draw.x, draw.y, draw.w, draw.h);
  pc.restore();
  // Edge pixels stretched into the margin: left and right, then top and bottom (corners included).
  pc.drawImage(padded, pad, pad, 1, h, 0, pad, pad, h);
  pc.drawImage(padded, pad + w - 1, pad, 1, h, pad + w, pad, pad, h);
  pc.drawImage(padded, 0, pad, w + pad * 2, 1, 0, 0, w + pad * 2, pad);
  pc.drawImage(padded, 0, pad + h - 1, w + pad * 2, 1, 0, pad + h, w + pad * 2, pad);
  oc.filter = `blur(${radius}px) saturate(1.35)`;
  oc.drawImage(padded, -pad, -pad);
  // PNG: JPEG's 8-pixel blocks would show once CSS scales the bitmap up.
  return out.toDataURL('image/png');
}

function remember(key: string, value: string | null) {
  blurred.delete(key);
  blurred.set(key, value);
  while (blurred.size > MAX_CACHED) blurred.delete(blurred.keys().next().value as string);
}

/**
 * The background with its picture replaced by the blurred copy. Gradients
 * and colours are smooth already and come back as they are; a colour or
 * gradient layer over the picture (a dark variant's shade) stays on top.
 */
function blurredBackground(css: string, screenW: number, screenH: number): Promise<string | null> {
  const key = `${Math.round(screenW)}x${Math.round(screenH)}|${css}`;
  if (blurred.has(key)) return Promise.resolve(blurred.get(key) ?? null);
  const running = pending.get(key);
  if (running) return running;
  const image = backgroundImage(css);
  const p = (image ? drawBlurred(image.url, screenW, screenH).then((url) => (url ? replaceBackgroundImage(css, image.layer, url) : null)) : Promise.resolve(css))
    .catch((err: Error) => {
      console.warn(`[wallpaper] no blurred copy: ${err.message}`);
      return null;
    })
    .then((bg) => {
      pending.delete(key);
      remember(key, bg);
      return bg;
    });
  pending.set(key, p);
  return p;
}

/**
 * The desktop picture blurred, sized for the surface this is drawn in. Null
 * until it is ready, and if it cannot be drawn (the caller keeps its plain look).
 * Render it early (the overlays do) so it is ready when Launchpad opens.
 */
export function useBlurredWallpaper(): string | null {
  const css = useWallpaperBackground();
  const scr = useScreen();
  const key = `${Math.round(scr.w)}x${Math.round(scr.h)}|${css}`;
  const [done, setDone] = useState<{ key: string; bg: string | null } | null>(null);
  // The custom photo is still being read: nothing to blur yet.
  const loading = css === WALLPAPER_LOADING;
  useEffect(() => {
    if (loading || blurred.has(key)) return;
    let live = true;
    void blurredBackground(css, scr.w, scr.h).then((bg) => live && setDone({ key, bg }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loading]);
  if (loading) return null;
  if (blurred.has(key)) return blurred.get(key) ?? null;
  return done?.key === key ? done.bg : null;
}
