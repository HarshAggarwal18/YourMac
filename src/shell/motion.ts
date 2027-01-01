import { toScreen as pointToScreen, winOf } from '../system/surface';
import type { Rect } from '../system/types';

/** Elements in the Dock that windows minimize into, keyed by `win:<id>` or `app:<id>`. */
const targets = new Map<string, HTMLElement>();

export function registerDockTarget(key: string, el: HTMLElement | null) {
  if (el) targets.set(key, el);
  else targets.delete(key);
}

export function dockTargetRect(key: string): Rect | null {
  const el = targets.get(key);
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  // Screen coordinates: the tile is in the Dock's surface, the animated window may be in another.
  const p = pointToScreen(winOf(el), r.left, r.top);
  return { x: p.x, y: p.y, w: r.width, h: r.height };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

type Side = 'bottom' | 'left' | 'right';

/**
 * Genie effect. The window's outline bends into a funnel that ends at the
 * Dock tile, then the content slides down through it. Implemented with a
 * per-frame clip-path polygon and a translation, so live content keeps
 * rendering and no snapshot is needed.
 */
export function genie(el: HTMLElement, from: Rect, to: Rect, side: Side, reverse: boolean, duration = 560): Promise<void> {
  return new Promise((resolve) => {
    const rows = 36;
    // Work in "dock space": main axis points toward the Dock, cross axis runs along it.
    const toLocal = (x: number, y: number): [number, number] => {
      if (side === 'bottom') return [x, y];
      if (side === 'left') return [y, -x];
      return [y, x];
    };
    const toScreen = (c: number, m: number): [number, number] => {
      if (side === 'bottom') return [c, m];
      if (side === 'left') return [-m, c];
      return [m, c];
    };
    const rectLocal = (r: Rect) => {
      const a = toLocal(r.x, r.y);
      const b = toLocal(r.x + r.w, r.y + r.h);
      return { c0: Math.min(a[0], b[0]), c1: Math.max(a[0], b[0]), m0: Math.min(a[1], b[1]), m1: Math.max(a[1], b[1]) };
    };
    const W = rectLocal(from);
    const T = rectLocal(to);
    const neck = T.m0 + (T.m1 - T.m0) * 0.35;
    // rAF timestamps are relative to the time origin of the window that runs the frame.
    const win = winOf(el);
    const start = win.performance.now();
    el.style.willChange = 'clip-path, transform';

    const frame = (now: number) => {
      let t = clamp01((now - start) / duration);
      if (reverse) t = 1 - t;
      const e = ease(t);
      const p1 = smooth(clamp01(e / 0.45));
      const p2 = smooth(clamp01((e - 0.22) / 0.78));
      const travel = (neck - W.m0) * p2;
      const curveTop = lerp(W.m0, W.m0 + (W.m1 - W.m0) * 0.15, p1);
      const left: [number, number][] = [];
      const right: [number, number][] = [];
      const top = W.m0 + travel;
      const bottom = Math.min(W.m1 + travel, neck);
      for (let i = 0; i <= rows; i++) {
        const m = lerp(top, bottom, i / rows);
        const s = smooth(clamp01((m - curveTop) / Math.max(1, neck - curveTop)));
        const k = s * p1;
        left.push([lerp(W.c0, T.c0, k), m]);
        right.push([lerp(W.c1, T.c1, k), m]);
      }
      const poly = [...left, ...right.reverse()].map(([c, m]) => {
        const [sx, sy] = toScreen(c, m);
        // Convert to element-local coordinates, accounting for the slide.
        const [ox, oy] = toScreen(0, travel);
        return `${(sx - from.x - ox).toFixed(1)}px ${(sy - from.y - oy).toFixed(1)}px`;
      });
      const [dx, dy] = toScreen(0, travel);
      el.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      el.style.clipPath = `polygon(${poly.join(',')})`;
      el.style.opacity = e > 0.96 ? String(1 - (e - 0.96) / 0.04) : '1';
      const done = reverse ? t <= 0 : t >= 1;
      if (!done) win.requestAnimationFrame(frame);
      else {
        el.style.willChange = '';
        resolve();
      }
    };
    win.requestAnimationFrame(frame);
  });
}

/** Scale effect: the window shrinks straight into its Dock tile. */
export function scaleInto(el: HTMLElement, from: Rect, to: Rect, reverse: boolean, duration = 320): Promise<void> {
  const sx = to.w / from.w;
  const sy = to.h / from.h;
  const s = Math.max(sx, sy);
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const end = { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0.2 };
  const startKf = { transform: 'translate(0,0) scale(1)', opacity: 1 };
  const anim = el.animate(reverse ? [end, startKf] : [startKf, end], {
    duration,
    easing: 'cubic-bezier(.4,0,.2,1)',
    fill: 'forwards',
  });
  return anim.finished.then(() => {
    anim.cancel();
  });
}

export function resetMotionStyles(el: HTMLElement) {
  el.style.transform = '';
  el.style.clipPath = '';
  el.style.opacity = '';
  el.style.willChange = '';
}
