import { describe, expect, it } from 'vitest';
import { slotRect, tileRect, type DockGeometry } from '../../src/shell/dockLayout';

// A bottom Dock: three 50 px tiles, a 13 px separator, one tile, the Trash.
const bottom: DockGeometry = { side: 'bottom', size: 50, centre: 500, cross: 700, lengths: [50, 50, 50, 13, 50, 50], pad: 4 };
const total = 4 + 263 + 4; // pad + items + pad

describe('Dock rest layout', () => {
  it('places tiles along a centred Dock', () => {
    expect(tileRect(bottom, 0)).toEqual({ x: 500 - total / 2 + 4, y: 700, w: 50, h: 50 });
    expect(tileRect(bottom, 4)).toEqual({ x: 500 - total / 2 + 4 + 163, y: 700, w: 50, h: 50 });
  });

  it('puts a new minimized window just before the Trash, in a Dock one tile longer', () => {
    const trash = 5;
    const slot = slotRect(bottom, trash);
    expect(slot).toEqual({ x: 500 - (total + 50) / 2 + 4 + 213, y: 700, w: 50, h: 50 });
    // The Trash moves right by half a tile... and the new tile ends where it begins.
    expect(slot.x + slot.w).toBeCloseTo(tileRect(bottom, trash).x + 25);
  });

  it('gives windows minimized together consecutive slots', () => {
    const a = slotRect(bottom, 5, 0, 2);
    const b = slotRect(bottom, 5, 1, 2);
    expect(b.x - a.x).toBe(50);
    expect(slotRect(bottom, 5, 1)).toEqual(b);
  });

  it('lays out side Docks vertically', () => {
    const left: DockGeometry = { ...bottom, side: 'left', centre: 400, cross: 9 };
    const r = tileRect(left, 1);
    expect(r).toEqual({ x: 9, y: 400 - total / 2 + 4 + 50, w: 50, h: 50 });
    const sep = tileRect(left, 3);
    expect(sep.h).toBe(13);
  });
});
