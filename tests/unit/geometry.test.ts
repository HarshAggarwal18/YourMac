import { describe, expect, it } from 'vitest';
import { MENUBAR_H, clampToScreen, snapZone, spreadLayout, tileRect, workArea } from '../../src/system/geometry';

const screen = { w: 1440, h: 900 };

describe('workArea', () => {
  it('leaves room for the menu bar and a bottom dock', () => {
    const a = workArea(screen, { position: 'bottom', size: 48, autohide: false });
    expect(a.y).toBe(MENUBAR_H);
    expect(a.x).toBe(0);
    expect(a.y + a.h).toBeLessThan(screen.h);
  });
  it('moves the left edge for a left dock', () => {
    const a = workArea(screen, { position: 'left', size: 48, autohide: false });
    expect(a.x).toBeGreaterThan(0);
    expect(a.x + a.w).toBe(screen.w);
  });
});

describe('snapping', () => {
  it('maps screen edges to tiles', () => {
    expect(snapZone(0, 400, screen)).toBe('left');
    expect(snapZone(1439, 400, screen)).toBe('right');
    expect(snapZone(0, 30, screen)).toBe('tl');
    expect(snapZone(700, 10, screen)).toBe('fill');
    expect(snapZone(700, 400, screen)).toBeNull();
  });
  it('splits the work area in halves', () => {
    const area = { x: 0, y: 24, w: 1440, h: 800 };
    const l = tileRect(area, 'left');
    const r = tileRect(area, 'right');
    expect(l.w + r.w).toBe(area.w);
    expect(r.x).toBe(l.x + l.w);
  });
});

describe('clampToScreen', () => {
  it('keeps the title bar reachable', () => {
    const r = clampToScreen({ x: -2000, y: -50, w: 600, h: 400 }, screen);
    expect(r.x + r.w).toBeGreaterThan(0);
    expect(r.y).toBe(MENUBAR_H);
  });
});

describe('spreadLayout', () => {
  it('places windows inside the area without overlap', () => {
    const area = { x: 0, y: 0, w: 1400, h: 800 };
    const wins = [
      { x: 0, y: 0, w: 900, h: 600 },
      { x: 100, y: 100, w: 700, h: 500 },
      { x: 200, y: 50, w: 400, h: 600 },
      { x: 300, y: 300, w: 1200, h: 700 },
    ];
    const out = spreadLayout(wins, area);
    expect(out).toHaveLength(4);
    for (const r of out) {
      expect(r.x).toBeGreaterThanOrEqual(area.x);
      expect(r.y).toBeGreaterThanOrEqual(area.y);
      expect(r.x + r.w).toBeLessThanOrEqual(area.x + area.w + 0.5);
      expect(r.y + r.h).toBeLessThanOrEqual(area.y + area.h + 0.5);
    }
    for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
  });
});
