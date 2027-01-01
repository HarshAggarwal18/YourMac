/**
 * What each shell surface draws, and how its native window behaves.
 *
 * A surface never decides its own size: the host page gives it the display's
 * bounds. It only says whether it needs the mouse (capture), the keyboard
 * (focus), neither (passthrough: clicks go to the windows below), or nothing
 * at all (hidden).
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { native, type Bounds, type SurfaceMode } from '../../system/native';
import { useSettings } from '../../system/settings';
import { useSystem } from '../../system/store';
import { useSurface } from '../../system/surface';
import { DesktopIcons } from '../DesktopIcons';
import { Dock, DockStackHost } from '../Dock';
import { AlertHost, ContextMenuHost, ForceQuit, Toasts } from '../Hosts';
import { MenuBar } from '../MenuBar';
import { useShell } from '../shellState';
import { Wallpaper } from '../Wallpaper';
import { displayAt, displayById, useDisplays } from './displays';
import { AreaShot, useAreaShot } from './screenshot';

const Overlays = lazy(() => import('../overlays/index'));

const desktop = () => native!.desktop!;

/** Sends a surface's mode to its native window, once per change. */
function useSurfaceMode(mode: SurfaceMode, bounds?: Bounds) {
  const surface = useSurface();
  const last = useRef<string>('');
  useEffect(() => {
    if (!surface.name) return;
    const key = `${mode}|${bounds ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : ''}`;
    if (key === last.current) return;
    last.current = key;
    void desktop()
      .surface(surface.name, { mode, bounds })
      .catch((err: Error) => console.warn(`[surface] ${surface.name}: ${err.message}`));
  }, [surface.name, mode, bounds]);
}

/**
 * For a window that is mostly transparent: let clicks through everywhere except
 * over the elements matching `selector`. Windows still sends mouse moves while
 * clicks pass through, which is how we notice the pointer arriving.
 */
function useHitTest(selector: string, base: SurfaceMode, force = false): SurfaceMode {
  const surface = useSurface();
  const sent = useRef<SurfaceMode | null>(null);
  useEffect(() => {
    if (!surface.name || base !== 'passthrough') return;
    const win = surface.win;
    const send = (m: SurfaceMode) => {
      if (sent.current === m) return;
      sent.current = m;
      void desktop().surface(surface.name!, { mode: m }).catch(() => undefined);
    };
    const onMove = (e: MouseEvent) => {
      if (force) return send('capture');
      const el = win.document.elementFromPoint(e.clientX, e.clientY);
      send(el && el.closest(selector) ? 'capture' : 'passthrough');
    };
    const onLeave = () => !force && send('passthrough');
    win.addEventListener('mousemove', onMove);
    win.document.addEventListener('mouseleave', onLeave);
    send(force ? 'capture' : 'passthrough');
    return () => {
      win.removeEventListener('mousemove', onMove);
      win.document.removeEventListener('mouseleave', onLeave);
      sent.current = null;
    };
  }, [surface, selector, base, force]);
  return base;
}

// ------------------------------------------------------------ desktop

export function DesktopSurface() {
  const surface = useSurface();
  const primary = useDisplays((s) => s.displays.find((d) => d.id === surface.displayId)?.primary ?? true);
  useSurfaceMode('show');
  return (
    <div className="shell" style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <Wallpaper />
      {/* Like a Mac, files on the desktop show on the main display only. */}
      {primary && <DesktopIcons />}
    </div>
  );
}

// ------------------------------------------------------------ menu bar

export const MENUBAR_HEIGHT = 24;

export function MenubarSurface() {
  const surface = useSurface();
  const open = useShell((s) => s.menubarOpen === surface.name);
  // Windows keeps a normal window at least about 39 px tall, so this window can
  // be taller than the 24 px bar. Only the bar takes clicks (and, while a menu
  // is open, the whole screen); the strip below lets them through.
  useSurfaceMode('passthrough');
  useHitTest('.menubar', 'passthrough', open);
  return <MenuBar />;
}

/** The menu bar window grows to the whole display while a menu is open, so the menu fits and a click anywhere closes it. */
export async function setMenubarExpanded(name: string, displayId: string, open: boolean): Promise<void> {
  const d = displayById(displayId);
  if (!d) return;
  const b = d.bounds;
  await desktop().surface(name, {
    bounds: open ? b : { x: b.x, y: b.y, width: b.width, height: MENUBAR_HEIGHT },
    mode: open ? 'capture' : 'passthrough',
  });
}

// ------------------------------------------------------------ Dock

export const DOCK_WINDOW = 220;

export function dockWindowBounds(displayId: string, position: 'bottom' | 'left' | 'right'): Bounds | undefined {
  const d = displayById(displayId);
  if (!d) return;
  const b = d.bounds;
  if (position === 'bottom') return { x: b.x, y: b.y + b.height - DOCK_WINDOW, width: b.width, height: DOCK_WINDOW };
  if (position === 'left') return { x: b.x, y: b.y, width: DOCK_WINDOW, height: b.height };
  return { x: b.x + b.width - DOCK_WINDOW, y: b.y, width: DOCK_WINDOW, height: b.height };
}

export function DockSurface() {
  const surface = useSurface();
  const position = useSettings((s) => s.dockPosition);
  const size = useSettings((s) => s.dockSize);
  const autohide = useSettings((s) => s.dockAutohide);
  const dragging = useShell((s) => !!s.dockDragging);
  const displays = useDisplays((s) => s.displays);
  const bounds = dockWindowBounds(surface.displayId, position);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useRef(bounds);
  if (bounds && JSON.stringify(bounds) !== JSON.stringify(stable.current)) stable.current = bounds;

  useSurfaceMode('passthrough', stable.current);
  useHitTest('.dock, .dock-label', 'passthrough', dragging);

  // Keep maximized windows clear of the Dock, like a Mac. An auto-hiding Dock reserves nothing.
  useLayoutEffect(() => {
    const id = `dock:${surface.displayId}`;
    const measure = () => {
      const bg = surface.win.document.querySelector('.dock-bg');
      const r = bg?.getBoundingClientRect();
      const vw = surface.win.innerWidth;
      const vh = surface.win.innerHeight;
      if (!r || !r.width) return null;
      if (position === 'bottom') return Math.ceil(vh - r.top);
      if (position === 'left') return Math.ceil(r.right);
      return Math.ceil(vw - r.left);
    };
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      const thickness = autohide ? 0 : measure();
      if (thickness === null) return;
      void desktop()
        .appbar(id, thickness > 0 ? { displayId: surface.displayId, edge: position, thickness: thickness + 4 } : null)
        .catch(() => undefined);
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [surface, position, size, autohide, displays]);

  return <Dock />;
}

// ------------------------------------------------------------ overlay

/** Overlays that are drawn over the whole display and take the keyboard. */
const MODAL = new Set(['spotlight', 'launchpad', 'mission', 'expose', 'control', 'notifications', 'forcequit']);

export function OverlaySurface() {
  const surface = useSurface();
  const active = useDisplays((s) => (s.active || s.displays.find((d) => d.primary)?.id) === surface.displayId);
  const overlay = useSystem((s) => s.overlay);
  const alert = useSystem((s) => !!s.alert);
  const quickLook = useSystem((s) => !!s.quickLook);
  const menu = useSystem((s) => s.contextMenu);
  const stack = useShell((s) => s.dockStack);
  const toasts = useSystem((s) => s.toasts.length > 0);
  const focusMode = useSettings((s) => s.focusMode);
  const areaShot = useAreaShot((s) => s.displayId === surface.displayId);
  const here = (p: { x: number; y: number } | null | undefined) => !!p && displayAt(p.x, p.y)?.id === surface.displayId;

  const menuHere = here(menu);
  const stackHere = here(stack);
  const modal = (active && ((overlay && MODAL.has(overlay)) || alert || quickLook)) || areaShot;
  const mode: SurfaceMode = modal || menuHere ? 'focus' : stackHere || (active && overlay === 'switcher') ? 'capture' : active && toasts && !focusMode ? 'passthrough' : 'hidden';

  useSurfaceMode(mode);
  useHitTest('.toast', mode);

  return (
    <div className="shell overlay-surface" style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      {active && (
        <Suspense fallback={null}>
          <Overlays />
        </Suspense>
      )}
      {active && <ForceQuit />}
      {active && <Toasts />}
      {stackHere && <DockStackHost />}
      {menuHere && <ContextMenuHost />}
      {active && <AlertHost />}
      {areaShot && <AreaShot />}
    </div>
  );
}
