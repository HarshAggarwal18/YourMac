import { describe, expect, it } from 'vitest';
import {
  backgroundImage,
  backgroundLayers,
  BLUR_LONG_EDGE,
  blurPlan,
  replaceBackgroundImage,
  WALLPAPER_LOADING,
  wallpaperBackground,
  wallpaperById,
  WALLPAPERS,
} from '../../src/system/wallpapers';

const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ,AAAB';

describe('the desktop picture as CSS', () => {
  it('shows a custom photo, not the first built-in wallpaper', () => {
    expect(wallpaperBackground('custom', 'light', PHOTO)).toBe(`url("${PHOTO}") center / cover no-repeat`);
    expect(wallpaperBackground('custom', 'dark', PHOTO)).toContain(PHOTO);
    expect(wallpaperBackground('custom', 'light', PHOTO)).not.toBe(wallpaperById('custom').css);
  });
  it('waits for the photo instead of flashing another wallpaper, and falls back when none is stored', () => {
    expect(wallpaperBackground('custom', 'light', undefined)).toBe(WALLPAPER_LOADING);
    expect(wallpaperBackground('custom', 'light', null)).toBe(WALLPAPERS[0].css);
  });
  it('uses the dark variant in Dark appearance', () => {
    const headlands = wallpaperById('headlands');
    expect(wallpaperBackground('headlands', 'dark', undefined)).toBe(headlands.darkCss);
    expect(wallpaperBackground('headlands', 'light', undefined)).toBe(headlands.css);
    expect(wallpaperBackground('dunes', 'dark', undefined)).toBe(wallpaperById('dunes').css);
  });
});

describe('background layers', () => {
  it('splits only at top-level commas', () => {
    const dark = wallpaperById('headlands').darkCss!;
    const layers = backgroundLayers(dark);
    expect(layers).toHaveLength(2);
    expect(layers[0]).toMatch(/^linear-gradient\(rgba\(8, 6, 40, 0\.5\), rgba\(8, 6, 40, 0\.42\)\)$/);
    expect(backgroundLayers(wallpaperById('aurora').css)).toHaveLength(4);
    // The comma inside a data URL is not a layer boundary.
    expect(backgroundLayers(`url("${PHOTO}") center / cover no-repeat`)).toHaveLength(1);
    expect(backgroundLayers(`url(${PHOTO}) center`)).toHaveLength(1);
  });
  it('finds the picture layer', () => {
    expect(backgroundImage(wallpaperById('dunes').css)).toEqual({ layer: 0, url: './wallpapers/dunes.svg' });
    expect(backgroundImage(wallpaperById('headlands').darkCss!)).toEqual({ layer: 1, url: './wallpapers/headlands.svg' });
    expect(backgroundImage(`url('${PHOTO}') center / cover`)).toEqual({ layer: 0, url: PHOTO });
    expect(backgroundImage('url(a.png)')).toEqual({ layer: 0, url: 'a.png' });
    expect(backgroundImage(wallpaperById('sky').css)).toBeNull();
    expect(backgroundImage(WALLPAPER_LOADING)).toBeNull();
  });
  it('swaps in the blurred copy and keeps a shade on top', () => {
    const dark = wallpaperById('headlands').darkCss!;
    const out = replaceBackgroundImage(dark, 1, 'data:image/png;base64,QQ==');
    expect(out).toBe(`${backgroundLayers(dark)[0]}, url("data:image/png;base64,QQ==") center / cover no-repeat`);
    expect(replaceBackgroundImage(dark, 5, 'x')).toBe(dark);
  });
});

describe('blur plan', () => {
  it('draws a small bitmap in the screen’s shape', () => {
    const p = blurPlan(3200, 2000, 1920, 1080)!;
    expect(Math.max(p.w, p.h)).toBe(BLUR_LONG_EDGE);
    expect(p.w / p.h).toBeCloseTo(1920 / 1080, 1);
    expect(p.radius).toBeGreaterThanOrEqual(8);
    expect(p.pad).toBe(p.radius * 3);
  });
  it('covers the screen like background-size: cover, centred', () => {
    const p = blurPlan(3200, 2000, 1920, 1080)!;
    // A 16:10 picture on a 16:9 screen: full width, cropped top and bottom.
    expect(p.draw.w).toBeCloseTo(p.w, 5);
    expect(p.draw.h).toBeGreaterThan(p.h);
    expect(p.draw.x).toBeCloseTo(p.pad, 5);
    expect(p.draw.y + p.draw.h / 2).toBeCloseTo(p.pad + p.h / 2, 5);
    // A tall photo: full width, cropped more at the top and bottom.
    const tall = blurPlan(1000, 3000, 1920, 1080)!;
    expect(tall.draw.w).toBeCloseTo(tall.w, 5);
    expect(tall.draw.y).toBeLessThan(tall.pad);
    // A wide panorama: full height, cropped at the sides.
    const wide = blurPlan(6000, 1000, 1920, 1080)!;
    expect(wide.draw.h).toBeCloseTo(wide.h, 5);
    expect(wide.draw.x).toBeLessThan(wide.pad);
  });
  it('keeps small screens at their own size and fills with a picture of no size', () => {
    const p = blurPlan(0, 0, 300, 200)!;
    expect([p.w, p.h]).toEqual([300, 200]);
    expect(p.draw).toEqual({ x: p.pad, y: p.pad, w: 300, h: 200 });
  });
  it('refuses unusable screen sizes', () => {
    expect(blurPlan(100, 100, 0, 1080)).toBeNull();
    expect(blurPlan(100, 100, 1920, Number.NaN)).toBeNull();
  });
});
