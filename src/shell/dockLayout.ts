/**
 * Where the Dock's tiles are when the Dock is at rest, in screen coordinates
 * (DIPs), for animations that end or start at a tile: the Genie of real
 * Windows windows (src/shell/native/genie.ts) and of YourMac's own native
 * windows in shell mode (src/shell/native/windows.tsx).
 *
 * Rest positions, never magnified ones: while the pointer is over the Dock the
 * tiles grow and shift, but a window must land where its tile will be once the
 * Dock settles. Each Dock registers a function that measures it on demand, so
 * the answer is always current (the Dock window can move with the display).
 */
import type { Rect } from '../system/types';
import { activeDisplay, displayOfRect } from './native/displays';

export type DockSide = 'bottom' | 'left' | 'right';

/** What a tile stands for, so callers can find "the tile of this app" or "of this window". */
export interface DockTileInfo {
  /** The Dock item key ('app:finder', 'ext:<target>', 'ext-run:<key>', 'extwin:<hwnd>', 'win:<id>', 'trash', ...). */
  key: string;
  kind: string;
  /** YourMac app id, for 'app' and 'window' tiles. */
  appId?: string;
  /** Windows app: the running app's key (appKeyOf) and the installed app's target. */
  extKey?: string;
  target?: string;
  hwnd?: number;
  windowId?: string;
}

export interface DockGeometry {
  side: DockSide;
  /** Tile size at rest. */
  size: number;
  /** Screen coordinate of the Dock's middle along its length (x for a bottom Dock, y for a side Dock). */
  centre: number;
  /** Screen coordinate of the tiles' edge across the Dock (top for a bottom Dock, left for a side Dock). */
  cross: number;
  /** Length along the Dock of each item at rest, in order (tiles are `size`, separators narrower). */
  lengths: number[];
  /** Padding at both ends of the Dock. */
  pad: number;
}

export interface DockLayout extends DockGeometry {
  displayId: string;
  /** One per entry of `lengths`. */
  tiles: DockTileInfo[];
  /** Index a new minimized window's tile takes: just before the Trash. */
  windowInsert: number;
  /** Index a new app's tile takes: the end of the app section, before the separator in front of Downloads. */
  appInsert: number;
}

const sum = (list: number[], n = list.length) => {
  let s = 0;
  for (let i = 0; i < n && i < list.length; i++) s += list[i];
  return s;
};

function place(g: DockGeometry, along: number, length: number): Rect {
  return g.side === 'bottom' ? { x: along, y: g.cross, w: length, h: g.size } : { x: g.cross, y: along, w: g.size, h: length };
}

/** Rest rectangle of item `index`. */
export function tileRect(g: DockGeometry, index: number): Rect {
  const total = g.pad * 2 + sum(g.lengths);
  const along = g.centre - total / 2 + g.pad + sum(g.lengths, index);
  return place(g, along, g.lengths[index] ?? g.size);
}

/**
 * Rest rectangle of a tile that does not exist yet: the Dock (centred) grows
 * by `count` tiles inserted at index `at`, and this is the `k`-th of them.
 */
export function slotRect(g: DockGeometry, at: number, k = 0, count = k + 1): Rect {
  const total = g.pad * 2 + sum(g.lengths) + count * g.size;
  const along = g.centre - total / 2 + g.pad + sum(g.lengths, at) + k * g.size;
  return place(g, along, g.size);
}

// ------------------------------------------------------------ registry

type Measure = () => DockLayout | null;
const docks = new Map<string, Measure>(); // displayId -> measure
const listeners = new Set<() => void>();

/** A Dock registers how to measure itself. Returns the function that unregisters it. */
export function registerDock(displayId: string, measure: Measure): () => void {
  docks.set(displayId, measure);
  notifyDockChanged();
  return () => {
    if (docks.get(displayId) === measure) docks.delete(displayId);
    notifyDockChanged();
  };
}

/** A Dock's tiles, size or position changed. */
export function notifyDockChanged() {
  listeners.forEach((f) => f());
}

export function onDockChanged(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function measure(displayId: string): DockLayout | null {
  try {
    return docks.get(displayId)?.() ?? null;
  } catch {
    return null;
  }
}

/** The Dock on the display that holds `near` (a screen rect), else on the display in use, else any. */
export function dockLayoutNear(near?: Rect | null): DockLayout | null {
  const ids: string[] = [];
  if (near) {
    const d = displayOfRect(near);
    if (d) ids.push(d.id);
  }
  const a = activeDisplay();
  if (a) ids.push(a.id);
  ids.push(...docks.keys());
  for (const id of ids) {
    const l = measure(id);
    if (l) return l;
  }
  return null;
}

// ------------------------------------------------------------ lookups

/** Rest rect of the tile with this Dock item key. */
export function dockTileRect(key: string, near?: Rect | null): Rect | null {
  const l = dockLayoutNear(near);
  if (!l) return null;
  const i = l.tiles.findIndex((t) => t.key === key);
  return i < 0 ? null : tileRect(l, i);
}

/** Rest rect of an app's tile: a YourMac app by id, a Windows app by its running key or installed target. */
export function dockAppTileRect(app: { appId?: string; extKey?: string; target?: string }, near?: Rect | null): Rect | null {
  const l = dockLayoutNear(near);
  if (!l) return null;
  const i = l.tiles.findIndex(
    (t) =>
      (t.kind === 'app' || t.kind === 'external' || t.kind === 'extapp') &&
      ((!!app.appId && t.appId === app.appId) || (!!app.extKey && t.extKey === app.extKey) || (!!app.target && t.target === app.target)),
  );
  return i < 0 ? null : tileRect(l, i);
}

/**
 * Where the tile of a window minimized now will appear: the Dock grows by one
 * tile just before the Trash. `extra` counts windows minimized just before it
 * in the same action (Hide), whose tiles come first.
 */
export function newWindowTileRect(extra = 0, near?: Rect | null): Rect | null {
  const l = dockLayoutNear(near);
  return l ? slotRect(l, l.windowInsert, extra) : null;
}

/** Where the tile of an app that is not in the Dock yet will appear. */
export function newAppTileRect(near?: Rect | null): Rect | null {
  const l = dockLayoutNear(near);
  return l ? slotRect(l, l.appInsert) : null;
}

/** Position of an element in its document, ignoring CSS transforms (the Dock slides away when hidden). */
export function layoutBox(el: HTMLElement): Rect {
  let x = 0;
  let y = 0;
  for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) {
    x += n.offsetLeft;
    y += n.offsetTop;
  }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}
