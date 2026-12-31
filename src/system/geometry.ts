import type { Rect } from './types';

export const MENUBAR_H = 24;

export interface DockGeometry {
  position: 'bottom' | 'left' | 'right';
  size: number;
  autohide: boolean;
}

/** Space the dock occupies at rest, including its outer margin. */
export function dockThickness(dock: DockGeometry): number {
  if (dock.autohide) return 4;
  return Math.round(dock.size + 12 + 10);
}

/** The usable desktop between the menu bar and the dock. */
export function workArea(screen: { w: number; h: number }, dock: DockGeometry): Rect {
  const t = dockThickness(dock);
  const area: Rect = { x: 0, y: MENUBAR_H, w: screen.w, h: screen.h - MENUBAR_H };
  if (dock.position === 'bottom') area.h -= t;
  if (dock.position === 'left') {
    area.x += t;
    area.w -= t;
  }
  if (dock.position === 'right') area.w -= t;
  return area;
}

export type Tile =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'tl'
  | 'tr'
  | 'bl'
  | 'br'
  | 'fill'
  | 'center';

export function tileRect(area: Rect, tile: Tile, margin = 0): Rect {
  const m = margin;
  const halfW = (area.w - m * 3) / 2;
  const halfH = (area.h - m * 3) / 2;
  const fullW = area.w - m * 2;
  const fullH = area.h - m * 2;
  const x0 = area.x + m;
  const y0 = area.y + m;
  const x1 = area.x + m * 2 + halfW;
  const y1 = area.y + m * 2 + halfH;
  const r = (x: number, y: number, w: number, h: number): Rect => ({
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
  });
  switch (tile) {
    case 'left':
      return r(x0, y0, halfW, fullH);
    case 'right':
      return r(x1, y0, halfW, fullH);
    case 'top':
      return r(x0, y0, fullW, halfH);
    case 'bottom':
      return r(x0, y1, fullW, halfH);
    case 'tl':
      return r(x0, y0, halfW, halfH);
    case 'tr':
      return r(x1, y0, halfW, halfH);
    case 'bl':
      return r(x0, y1, halfW, halfH);
    case 'br':
      return r(x1, y1, halfW, halfH);
    case 'fill':
      return r(x0, y0, fullW, fullH);
    case 'center': {
      const w = Math.min(area.w * 0.7, 1100);
      const h = Math.min(area.h * 0.75, 800);
      return r(area.x + (area.w - w) / 2, area.y + (area.h - h) / 2, w, h);
    }
  }
}

/**
 * Which tile a dragged window should snap to for a pointer position, the way
 * dragging a window to a screen edge works on a current Mac. Returns null when
 * the pointer is not at an edge.
 */
export function snapZone(px: number, py: number, screen: { w: number; h: number }, edge = 6): Tile | null {
  const corner = 60;
  const atLeft = px <= edge;
  const atRight = px >= screen.w - edge;
  const atTop = py <= MENUBAR_H + 2;
  if (atLeft) {
    if (py < MENUBAR_H + corner) return 'tl';
    if (py > screen.h - corner) return 'bl';
    return 'left';
  }
  if (atRight) {
    if (py < MENUBAR_H + corner) return 'tr';
    if (py > screen.h - corner) return 'br';
    return 'right';
  }
  if (atTop) return 'fill';
  return null;
}

/** Keep at least part of the title bar reachable. */
export function clampToScreen(r: Rect, screen: { w: number; h: number }): Rect {
  const minVisible = 80;
  return {
    ...r,
    x: Math.min(Math.max(r.x, minVisible - r.w), screen.w - minVisible),
    y: Math.min(Math.max(r.y, MENUBAR_H), screen.h - 40),
  };
}

/**
 * Spread windows over an area without overlap, preserving each window's
 * aspect ratio and roughly its relative position. Used by Mission Control
 * and App Exposé. Returns rects in the same order as the input.
 */
export function spreadLayout(windows: Rect[], area: Rect, gap = 28): Rect[] {
  const n = windows.length;
  if (n === 0) return [];
  let best: { rows: number; scale: number[]; score: number } | null = null;
  for (let rows = 1; rows <= n; rows++) {
    const cols = Math.ceil(n / rows);
    const cw = (area.w - gap * (cols + 1)) / cols;
    const ch = (area.h - gap * (rows + 1)) / rows;
    if (cw <= 20 || ch <= 20) continue;
    const scale = windows.map((w) => Math.min(cw / w.w, ch / w.h, 1));
    const score = windows.reduce((s, w, i) => s + w.w * w.h * scale[i] * scale[i], 0);
    if (!best || score > best.score) best = { rows, scale, score };
  }
  if (!best) best = { rows: n, scale: windows.map(() => 0.1), score: 0 };
  const { rows, scale } = best;
  const cols = Math.ceil(n / rows);

  // Order by vertical then horizontal position so windows keep their place.
  const idx = windows.map((_, i) => i);
  idx.sort((a, b) => windows[a].y + windows[a].h / 2 - (windows[b].y + windows[b].h / 2));
  const rowsIdx: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const row = idx.slice(r * cols, r * cols + cols);
    if (row.length) rowsIdx.push(row.sort((a, b) => windows[a].x - windows[b].x));
  }
  const out: Rect[] = new Array(n);
  const rowHeights = rowsIdx.map((row) => Math.max(...row.map((i) => windows[i].h * scale[i])));
  const totalH = rowHeights.reduce((s, h) => s + h, 0) + gap * (rowsIdx.length - 1);
  let y = area.y + (area.h - totalH) / 2;
  rowsIdx.forEach((row, r) => {
    const widths = row.map((i) => windows[i].w * scale[i]);
    const totalW = widths.reduce((s, w) => s + w, 0) + gap * (row.length - 1);
    let x = area.x + (area.w - totalW) / 2;
    row.forEach((i, k) => {
      const w = widths[k];
      const h = windows[i].h * scale[i];
      out[i] = { x, y: y + (rowHeights[r] - h) / 2, w, h };
      x += w + gap;
    });
    y += rowHeights[r] + gap;
  });
  return out;
}
