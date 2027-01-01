import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { fullIconPlacement, iconFitOf, parseIconMeta, placeContent, type IconMeta } from '../../src/icons/iconFit';

const { analyzeAlpha, iconQuery, metaFromHelper, validMeta } = createRequire(import.meta.url)('../../electron/iconmeta.cjs');

const meta = (content: IconMeta['content'], opaqueCorners = false, size = 256): IconMeta => ({ width: size, height: size, content, opaqueCorners });

/** A size x size BGRA bitmap, transparent except for an opaque rectangle. */
function bitmap(size: number, fill: { x: number; y: number; w: number; h: number } | null, alpha = 255) {
  const buf = new Uint8Array(size * size * 4);
  if (fill) {
    for (let y = fill.y; y < fill.y + fill.h; y++) for (let x = fill.x; x < fill.x + fill.w; x++) buf[(y * size + x) * 4 + 3] = alpha;
  }
  return buf;
}

describe('icon fit rule', () => {
  it('fills the squircle when the icon brings its own square plate', () => {
    expect(iconFitOf(meta({ x: 0, y: 0, w: 256, h: 256 }, true))).toBe('squircle');
  });

  it('draws modern icons full size from 96 px of 256', () => {
    expect(iconFitOf(meta({ x: 80, y: 60, w: 96, h: 40 }))).toBe('full');
    expect(iconFitOf(meta({ x: 20, y: 24, w: 216, h: 208 }))).toBe('full');
    // The rule scales with the picture.
    expect(iconFitOf(meta({ x: 0, y: 0, w: 48, h: 48 }, false, 128))).toBe('full');
  });

  it('puts small legacy icons on a plate', () => {
    expect(iconFitOf(meta({ x: 104, y: 104, w: 95, h: 95 }))).toBe('plate');
    expect(iconFitOf(meta({ x: 112, y: 112, w: 32, h: 32 }))).toBe('plate');
  });

  it('uses the plate when nothing is known or the picture is empty', () => {
    expect(iconFitOf(null)).toBe('plate');
    expect(iconFitOf(meta(null))).toBe('plate');
  });

  it('an opaque plate wins over the size rule', () => {
    expect(iconFitOf(meta({ x: 100, y: 100, w: 20, h: 20 }, true))).toBe('squircle');
  });
});

describe('icon URL query', () => {
  it('reads what main.cjs writes', () => {
    const q = iconQuery({ w: 256, h: 256, content: { x: 12, y: 10, w: 232, h: 236 }, opaqueCorners: false });
    expect(q).toBe('s=256x256&box=12,10,232,236&oc=0');
    expect(parseIconMeta(`yourmac-file://app-icon/0123456789abcdef01234567.png?${q}`)).toEqual(meta({ x: 12, y: 10, w: 232, h: 236 }));
    expect(parseIconMeta(`x.png?${iconQuery({ w: 256, h: 256, content: null, opaqueCorners: true })}`)).toEqual(meta(null, true));
  });

  it('ignores URLs without a description or with a bad one', () => {
    expect(parseIconMeta(undefined)).toBeNull();
    expect(parseIconMeta('yourmac-file://app-icon/0123456789abcdef01234567.png')).toBeNull();
    expect(parseIconMeta('data:image/png;base64,AAAA?s=1x1&box=none&oc=0')).toBeNull();
    expect(parseIconMeta('x.png?s=256x256&box=250,0,10,10&oc=0')).toBeNull(); // outside the picture
    expect(parseIconMeta('x.png?s=256x256&box=1,2,3&oc=0')).toBeNull();
    expect(parseIconMeta('x.png?s=256x256&box=none&oc=yes')).toBeNull();
  });
});

describe('full-size placement', () => {
  it('scales the visible part so its longest side is 80% of the icon, centred', () => {
    expect(fullIconPlacement({ x: 0, y: 0, w: 200, h: 100 }, 100)).toEqual({ x: 10, y: 30, w: 80, h: 40 });
    const p = fullIconPlacement({ x: 30, y: 30, w: 100, h: 200 }, 100, 50, 49);
    expect(p.h).toBeCloseTo(80);
    expect(p.w).toBeCloseTo(40);
    expect(p.y + p.h / 2).toBeCloseTo(49);
  });

  it('enlarges a small legacy drawing to 48 units on the plate', () => {
    // A 32 px icon Windows centred on the 256 px canvas.
    expect(placeContent({ x: 112, y: 112, w: 32, h: 32 }, 48, 50, 49)).toEqual({ x: 26, y: 25, w: 48, h: 48 });
  });
});

describe('measuring icon pictures (electron/iconmeta.cjs)', () => {
  it('finds the visible box and ignores faint pixels', () => {
    const buf = bitmap(64, { x: 10, y: 12, w: 30, h: 20 });
    buf[(0 * 64 + 63) * 4 + 3] = 15; // below the visibility threshold
    expect(analyzeAlpha(buf, 64, 64)).toEqual({ content: { x: 10, y: 12, w: 30, h: 20 }, opaqueCorners: false });
  });

  it('reports an empty picture', () => {
    expect(analyzeAlpha(bitmap(32, null), 32, 32)).toEqual({ content: null, opaqueCorners: false });
  });

  it('sees an icon on its own square plate', () => {
    expect(analyzeAlpha(bitmap(64, { x: 0, y: 0, w: 64, h: 64 }, 230), 64, 64).opaqueCorners).toBe(true);
    // Rounded corners (one transparent corner pixel block) are not a square plate.
    const rounded = bitmap(64, { x: 0, y: 0, w: 64, h: 64 });
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (x + y < 8) rounded[(y * 64 + x) * 4 + 3] = 0;
    expect(analyzeAlpha(rounded, 64, 64).opaqueCorners).toBe(false);
  });

  it('takes the helper’s own measurements when it sends them', () => {
    expect(metaFromHelper({ key: 'k', ok: true, w: 256, h: 256, content: { x: 1, y: 2, w: 3, h: 4 }, opaqueCorners: false }, 256)).toEqual({
      w: 256,
      h: 256,
      content: { x: 1, y: 2, w: 3, h: 4 },
      opaqueCorners: false,
    });
    expect(metaFromHelper({ key: 'k', ok: true, w: 256, h: 256 }, 256)).toBeNull(); // an older helper
    expect(validMeta({ w: 256, h: 256, content: { x: 250, y: 0, w: 10, h: 10 }, opaqueCorners: false })).toBeNull();
  });
});
