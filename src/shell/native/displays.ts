import { create } from 'zustand';
import type { Bounds, DisplayInfo } from '../../system/native';
import type { Rect } from '../../system/types';

/** The displays YourMac draws on in shell mode, and the one the person is using. */
interface DisplayState {
  displays: DisplayInfo[];
  /** Display that gets Spotlight, Launchpad and other overlays. */
  active: string;
  set: (patch: Partial<Omit<DisplayState, 'set'>>) => void;
}

export const useDisplays = create<DisplayState>()((set) => ({
  displays: [],
  active: '',
  set: (patch) => set(patch),
}));

export const toRect = (b: Bounds): Rect => ({ x: b.x, y: b.y, w: b.width, h: b.height });

const inside = (b: Bounds, x: number, y: number) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;

function overlap(a: Bounds, r: Rect): number {
  const w = Math.min(a.x + a.width, r.x + r.w) - Math.max(a.x, r.x);
  const h = Math.min(a.y + a.height, r.y + r.h) - Math.max(a.y, r.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function primaryDisplay(): DisplayInfo | undefined {
  const list = useDisplays.getState().displays;
  return list.find((d) => d.primary) ?? list[0];
}

export function displayById(id: string | undefined): DisplayInfo | undefined {
  const list = useDisplays.getState().displays;
  return list.find((d) => d.id === id) ?? primaryDisplay();
}

/** The display under a screen point, or the nearest one. */
export function displayAt(x: number, y: number): DisplayInfo | undefined {
  const list = useDisplays.getState().displays;
  const hit = list.find((d) => inside(d.bounds, x, y));
  if (hit) return hit;
  let best: DisplayInfo | undefined;
  let dist = Infinity;
  for (const d of list) {
    const cx = Math.max(d.bounds.x, Math.min(x, d.bounds.x + d.bounds.width));
    const cy = Math.max(d.bounds.y, Math.min(y, d.bounds.y + d.bounds.height));
    const n = Math.hypot(cx - x, cy - y);
    if (n < dist) {
      dist = n;
      best = d;
    }
  }
  return best;
}

/** The display that holds most of a rectangle. */
export function displayOfRect(r: Rect): DisplayInfo | undefined {
  const list = useDisplays.getState().displays;
  let best: DisplayInfo | undefined;
  let area = 0;
  for (const d of list) {
    const a = overlap(d.bounds, r);
    if (a > area) {
      area = a;
      best = d;
    }
  }
  return best ?? displayAt(r.x + r.w / 2, r.y + r.h / 2);
}

export function activeDisplay(): DisplayInfo | undefined {
  return displayById(useDisplays.getState().active);
}

export function setActiveDisplay(id: string | undefined) {
  if (id && useDisplays.getState().active !== id) useDisplays.getState().set({ active: id });
}
