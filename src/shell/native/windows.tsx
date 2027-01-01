/**
 * Keeps YourMac's windows (the store) and their native windows in step.
 *
 * The store stays the source of truth for what the person asked for (open,
 * focus, minimize, zoom, close, Spaces). Windows is the source of truth for
 * what happened outside YourMac's control: the person dragged or resized a
 * window, pressed Alt+F4, or another app took focus. Both directions go
 * through here, and each side is only told about real differences, so the
 * two never echo each other.
 *
 * Minimizing and restoring use the Genie (or Scale) effect like every other
 * window on this desktop: the native helper plays it into and out of the Dock
 * tile (see genie.ts), and Windows' own minimize animation stays off while
 * YourMac is the desktop. Without the helper they minimize the plain way.
 */
import { createRoot, type Root } from 'react-dom/client';
import { appFor } from '../../apps/registry';
import { native, type Bounds, type DesktopEvent } from '../../system/native';
import { useSettings } from '../../system/settings';
import { useSystem, type SystemState } from '../../system/store';
import { focusedWindow, registerSurface, SurfaceContext, type Surface } from '../../system/surface';
import type { Rect, WindowState } from '../../system/types';
import { dockAppTileRect, dockTileRect, newAppTileRect, newWindowTileRect } from '../dockLayout';
import { displayOfRect, setActiveDisplay } from './displays';
import { NativeWindow } from './NativeWindow';
import { forgetDocument, openNativeWindow } from './open';

type Target = 'shown' | 'hidden' | 'minimized';

interface Entry {
  id: string;
  name: string;
  surface?: Surface;
  root?: Root;
  unregister?: () => void;
  /** The native window exists and has been shown once. */
  ready: boolean;
  /** Closing was requested; ignore everything else. */
  closed: boolean;
  target: Target;
  /** Last bounds we know the native window has (DIP). */
  bounds: Rect | null;
  fullscreen: boolean;
  title: string;
  /** The native window has keyboard focus. */
  active: boolean;
}

const entries = new Map<string, Entry>();
const desktop = () => native!.desktop!;
const nameOf = (id: string) => `win:${id}`;
const idOf = (name: string) => (name.startsWith('win:') ? name.slice(4) : null);

const act = (e: Entry, action: string, arg?: unknown) => desktop().window(e.name, action, arg).catch((err: Error) => console.warn(`[window] ${action} ${e.name}: ${err.message}`));

function targetOf(s: SystemState, w: WindowState): Target {
  if (w.phase === 'minimizing' || w.phase === 'minimized') return 'minimized';
  if (w.hidden || w.spaceId !== s.currentSpace) return 'hidden';
  // Show Desktop moves every window out of the way until it is toggled off.
  if (s.overlay === 'desktop') return 'hidden';
  return 'shown';
}

const differs = (a: Rect | null, b: Rect) => !a || Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1 || Math.abs(a.w - b.w) > 1 || Math.abs(a.h - b.h) > 1;
const rectOf = (w: WindowState): Rect => ({ x: Math.round(w.x), y: Math.round(w.y), w: Math.round(w.w), h: Math.round(w.h) });
const fromBounds = (b: Bounds): Rect => ({ x: b.x, y: b.y, w: b.width, h: b.height });

/** A solid colour for the native window behind the page while it loads. */
function backgroundFor(appId: string): string {
  const def = appFor(appId);
  const css = getComputedStyle(document.documentElement);
  const token = css.getPropertyValue('--window-bg').trim();
  const dark = document.documentElement.dataset.theme === 'dark';
  const fallback = dark ? '#1e1e1e' : '#ffffff';
  const bg = def?.background && def.background !== 'transparent' && !def.background.includes('var(') ? def.background : token;
  return bg && !bg.includes('var(') ? bg : fallback;
}

async function create(w: WindowState) {
  const def = appFor(w.appId);
  if (!def) return;
  const e: Entry = {
    id: w.id,
    name: nameOf(w.id),
    ready: false,
    closed: false,
    target: 'hidden',
    bounds: rectOf(w),
    fullscreen: false,
    title: w.title,
    active: false,
  };
  entries.set(w.id, e);
  let opened;
  try {
    opened = await openNativeWindow(
      e.name,
      {
        ...rectOf(w),
        minWidth: def.minSize?.w,
        minHeight: def.minSize?.h,
        title: w.title,
        background: backgroundFor(w.appId),
        resizable: def.resizable !== false,
        vibrant: def.background === 'transparent',
      },
      w.title,
    );
  } catch (err) {
    console.error(`[window] could not open ${w.appId}`, err);
    entries.delete(w.id);
    useSystem.getState().remove(w.id);
    return;
  }
  if (e.closed) {
    opened.win.close();
    return;
  }
  const surface: Surface = { kind: 'window', displayId: displayOfRect(rectOf(w))?.id ?? 'main', win: opened.win, windowId: w.id, name: e.name };
  e.surface = surface;
  e.unregister = registerSurface(surface);
  e.root = createRoot(opened.root);
  e.root.render(
    <SurfaceContext.Provider value={surface}>
      <NativeWindow id={w.id} />
    </SurfaceContext.Provider>,
  );
  // Show it once the first frame is painted, so Windows never shows a blank window.
  opened.win.requestAnimationFrame(() =>
    opened.win.requestAnimationFrame(() => {
      if (e.closed) return;
      e.ready = true;
      reconcile(useSystem.getState(), null);
    }),
  );
}

function dispose(e: Entry) {
  e.closed = true;
  entries.delete(e.id);
  if (e.surface) forgetDocument(e.surface.win);
  e.unregister?.();
  // Unmount after Windows has closed it, so the page never flashes empty.
  const root = e.root;
  setTimeout(() => root?.unmount(), 0);
}

/**
 * The Dock tile a window minimizes into, or comes back out of: its app's tile
 * with "Minimize windows into application icon", else its own tile (which a
 * window being minimized does not have yet: then the one it will get, after
 * the tiles of windows minimized just before it that the Dock has not drawn yet).
 */
function dockRectFor(s: SystemState, w: WindowState, e: Entry, restoring: boolean): Rect | null {
  const near = e.bounds ?? rectOf(w);
  if (useSettings.getState().minimizeToAppIcon) return dockAppTileRect({ appId: w.appId }, near) ?? newAppTileRect(near);
  if (restoring) return dockTileRect(`win:${w.id}`, near) ?? dockAppTileRect({ appId: w.appId }, near);
  const at = w.minimizedAt ?? Date.now();
  const ahead = Object.values(s.windows).filter(
    (o) => o.id !== w.id && (o.phase === 'minimizing' || o.phase === 'minimized') && (o.minimizedAt ?? 0) <= at && !dockTileRect(`win:${o.id}`, near),
  ).length;
  return dockTileRect(`win:${w.id}`, near) ?? newWindowTileRect(ahead, near);
}

function closeNative(e: Entry) {
  if (e.closed) return;
  if (e.ready || e.surface) void act(e, 'close');
  dispose(e);
}

function apply(s: SystemState, prev: SystemState | null, w: WindowState, e: Entry) {
  const target = targetOf(s, w);
  const focused = s.focusedId === w.id;

  // Full screen first: it changes bounds.
  if (w.fullscreen !== e.fullscreen) {
    e.fullscreen = w.fullscreen;
    void act(e, 'fullscreen', w.fullscreen);
  }

  if (!w.fullscreen) {
    const r = rectOf(w);
    if (differs(e.bounds, r)) {
      e.bounds = r;
      void act(e, 'setBounds', r);
    }
  }

  if (w.title !== e.title) {
    e.title = w.title;
    void act(e, 'setTitle', w.title);
  }

  if (target !== e.target) {
    const from = e.target;
    e.target = target;
    if (target === 'minimized') {
      const to = dockRectFor(s, w, e, false);
      void act(e, 'minimize', to ? { to } : undefined);
    } else if (target === 'hidden') void act(e, 'hide');
    else if (from === 'minimized') {
      const src = dockRectFor(s, w, e, true);
      void act(e, 'restore', { ...(src ? { from: src } : {}), focus: focused });
    } else void act(e, focused ? 'show' : 'showInactive');
  } else if (target === 'shown' && focused && !e.active && (!prev || prev.focusedId !== w.id || prev.windows[w.id]?.phase !== w.phase)) {
    void act(e, 'focus');
  }

  // The helper animates minimizing and restoring on its own (electron/desktop.cjs
  // keeps focus requests from cutting a restore short); Windows animates opening.
  // So the store's in-between phases end at once.
  if (w.phase === 'minimizing') useSystem.getState().setPhaseOf(w.id, 'minimized');
  else if (w.phase === 'restoring' || w.phase === 'opening') useSystem.getState().setPhaseOf(w.id, 'open');
}

let reconciling = false;
let again = false;

function reconcile(s: SystemState, prev: SystemState | null) {
  if (reconciling) {
    // setPhaseOf in apply() re-enters through the store subscription.
    again = true;
    return;
  }
  reconciling = true;
  try {
    let state = s;
    do {
      again = false;
      for (const w of Object.values(state.windows)) {
        const e = entries.get(w.id);
        if (w.phase === 'closing') {
          if (e) closeNative(e);
          continue;
        }
        if (!e) {
          void create(w);
          continue;
        }
        if (e.ready && !e.closed) apply(state, prev, w, e);
      }
      for (const e of [...entries.values()]) if (!state.windows[e.id]) closeNative(e);
      prev = state;
      state = useSystem.getState();
    } while (again);
  } finally {
    reconciling = false;
  }
}

// ------------------------------------------------------------ events from Windows

let blurTimer: ReturnType<typeof setTimeout> | undefined;

function onEvent(evt: DesktopEvent) {
  if (!('name' in evt)) return;
  const id = idOf(evt.name);
  if (!id) return;
  const e = entries.get(id);
  const sys = useSystem.getState();
  const w = sys.windows[id];
  switch (evt.type) {
    case 'focus':
      if (e) e.active = true;
      clearTimeout(blurTimer);
      if (w && sys.focusedId !== id && w.phase !== 'closing') sys.focus(id);
      if (e?.surface) setActiveDisplay(e.surface.displayId);
      break;
    case 'blur':
      if (e) e.active = false;
      // Another app took focus: no YourMac window is the key window any more.
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        const anyActive = [...entries.values()].some((x) => x.active);
        const s = useSystem.getState();
        if (!anyActive && !focusedWindow() && s.focusedId === id) s.focus(null);
      }, 120);
      break;
    case 'bounds': {
      if (!e || !w || w.fullscreen) break;
      const r = fromBounds(evt.bounds);
      e.bounds = r;
      if (differs(rectOf(w), r)) sys.setBounds(id, r, false);
      const d = displayOfRect(r);
      if (e.surface && d) e.surface.displayId = d.id;
      break;
    }
    case 'minimize':
      if (e) e.target = 'minimized';
      if (w && w.phase !== 'minimized' && w.phase !== 'minimizing') {
        sys.minimize(id);
        useSystem.getState().setPhaseOf(id, 'minimized');
      }
      break;
    case 'restore':
      if (e && e.target === 'minimized') {
        e.target = 'shown';
        if (w && (w.phase === 'minimized' || w.phase === 'minimizing')) sys.restore(id);
      }
      break;
    case 'close-request':
      // Alt+F4 or closing from outside YourMac: same as the red button.
      if (w) sys.close(id);
      break;
    case 'closed':
      if (e) dispose(e);
      if (w && w.phase !== 'closing') sys.remove(id);
      break;
    case 'titlebar-dblclick': {
      const action = useSettings.getState().titlebarDoubleClick;
      if (action === 'zoom') sys.toggleZoom(id);
      else if (action === 'minimize') sys.minimize(id);
      break;
    }
    case 'enter-full-screen':
    case 'leave-full-screen':
      if (e) e.fullscreen = evt.type === 'enter-full-screen';
      if (w && w.fullscreen !== (evt.type === 'enter-full-screen')) sys.toggleFullscreen(id);
      break;
    default:
      break;
  }
}

export function startWindowManager(): () => void {
  const unsub = useSystem.subscribe((s, prev) => {
    const desktopChanged = (s.overlay === 'desktop') !== (prev.overlay === 'desktop');
    if (s.windows !== prev.windows || s.focusedId !== prev.focusedId || s.currentSpace !== prev.currentSpace || desktopChanged) reconcile(s, prev);
  });
  const off = desktop().onEvent(onEvent);
  reconcile(useSystem.getState(), null);
  return () => {
    unsub();
    off();
    for (const e of [...entries.values()]) closeNative(e);
  };
}

/** Whether one of YourMac's app windows has keyboard focus. */
export function anyWindowActive(): boolean {
  return [...entries.values()].some((e) => e.active);
}

/** Give keyboard focus back to a YourMac window. */
export function focusNative(id: string) {
  const e = entries.get(id);
  if (e && e.ready && !e.closed) void act(e, 'focus');
}

/** The native window of a YourMac window, if it is open. */
export function nativeWindowOf(id: string): Window | undefined {
  return entries.get(id)?.surface?.win;
}
