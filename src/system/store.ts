import { create } from 'zustand';
import { appFor } from '../apps/registry';
import { tileRect, workArea, type Tile } from './geometry';
import type { ExternalApp } from './native';
import { settings } from './settings';
import type { MenuDef, MenuItem, Notice, Overlay, Rect, Space, WindowState } from './types';

export type Phase = 'boot' | 'locked' | 'desktop' | 'sleep' | 'off' | 'restart';

export interface AlertButton {
  label: string;
  primary?: boolean;
  destructive?: boolean;
  action?: () => void;
}
export interface AlertState {
  title: string;
  message?: string;
  appId?: string;
  buttons: AlertButton[];
}

export interface SystemState {
  phase: Phase;
  windows: Record<string, WindowState>;
  /** z-order, last is front-most */
  order: string[];
  focusedId: string | null;
  spaces: Space[];
  currentSpace: string;
  overlay: Overlay | null;
  menus: Record<string, MenuDef[]>;
  launching: Record<string, true>;
  notices: Notice[];
  toasts: string[];
  contextMenu: { x: number; y: number; items: MenuItem[] } | null;
  quickLook: { paths: string[]; index: number } | null;
  alert: AlertState | null;
  externalApps: ExternalApp[];

  setPhase(p: Phase): void;
  launch(appId: string, props?: Record<string, unknown>): string | undefined;
  openWindow(appId: string, props?: Record<string, unknown>): string | undefined;
  activate(appId: string): void;
  focus(id: string | null): void;
  /** Close a window. A window with unsaved changes may veto this unless forced. */
  close(id: string, force?: boolean): void;
  remove(id: string): void;
  minimize(id: string): void;
  restore(id: string): void;
  setPhaseOf(id: string, phase: WindowState['phase']): void;
  setBounds(id: string, r: Partial<Rect>, tiled?: boolean): void;
  toggleZoom(id: string): void;
  tile(id: string, tile: Tile): void;
  toggleFullscreen(id: string): void;
  setTitle(id: string, title: string): void;
  setProps(id: string, props: Record<string, unknown>): void;
  setMenus(id: string, menus: MenuDef[] | null): void;
  quitApp(appId: string): void;
  hideApp(appId: string): void;
  hideOthers(appId: string): void;
  showAll(): void;
  switchSpace(id: string): void;
  addSpace(): void;
  removeSpace(id: string): void;
  moveToSpace(winId: string, spaceId: string): void;
  setOverlay(o: Overlay | null): void;
  toggleOverlay(o: Overlay): void;
  notify(n: Omit<Notice, 'id' | 'time'>): void;
  dismissToast(id: string): void;
  clearNotices(appId?: string): void;
  openContextMenu(x: number, y: number, items: MenuItem[]): void;
  closeContextMenu(): void;
  setQuickLook(q: SystemState['quickLook']): void;
  showAlert(a: AlertState | null): void;
  setExternalApps(apps: ExternalApp[]): void;
}

const closeGuards = new Map<string, () => boolean>();

/**
 * Let a window veto closing, e.g. to ask about unsaved changes. The guard
 * returns true to allow the close; otherwise it should close the window
 * itself later with close(id, true).
 */
export function setCloseGuard(id: string, guard: (() => boolean) | null) {
  if (guard) closeGuards.set(id, guard);
  else closeGuards.delete(id);
}

let seq = 0;
const uid = (prefix: string) => `${prefix}-${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const screenSize = () => ({ w: window.innerWidth, h: window.innerHeight });

/**
 * In the Windows desktop app the person's real apps replace some built-in
 * copies (Finder is File Explorer, and so on). Every launch goes through here,
 * so desktop icons, menus, the Dock and notifications all open the real app.
 * See src/system/realApps.ts.
 */
export interface LaunchRedirect {
  /** Whether launching a built-in app (with these props) goes to the real app instead. */
  replaces(appId: string, props?: Record<string, unknown>): boolean;
  /** Opens the real app (and any file, folder or URL in props) instead. */
  open(appId: string, props: Record<string, unknown>): void;
}
let launchRedirect: LaunchRedirect | null = null;
export function setLaunchRedirect(r: LaunchRedirect | null) {
  launchRedirect = r;
}

/**
 * In shell mode windows live on real displays, and Windows already keeps the
 * menu bar and Dock out of each display's work area; the shell sets this.
 */
let workAreaProvider: (() => Rect) | null = null;
export function setWorkAreaProvider(fn: (() => Rect) | null) {
  workAreaProvider = fn;
}

export function currentWorkArea(): Rect {
  if (workAreaProvider) return workAreaProvider();
  const s = settings();
  return workArea(screenSize(), { position: s.dockPosition, size: s.dockSize, autohide: s.dockAutohide });
}

const live = (w: WindowState) => w.phase !== 'closing';
const onScreen = (w: WindowState) => live(w) && w.phase !== 'minimized' && w.phase !== 'minimizing' && !w.hidden;

/** Front-most visible window in a space, by z-order. */
function topIn(state: Pick<SystemState, 'order' | 'windows'>, spaceId: string, except?: string): string | null {
  for (let i = state.order.length - 1; i >= 0; i--) {
    const w = state.windows[state.order[i]];
    if (w && w.id !== except && w.spaceId === spaceId && onScreen(w)) return w.id;
  }
  return null;
}

export const useSystem = create<SystemState>()((set, get) => ({
  phase: 'boot',
  windows: {},
  order: [],
  focusedId: null,
  spaces: [{ id: 'space-1' }],
  currentSpace: 'space-1',
  overlay: null,
  menus: {},
  launching: {},
  notices: [],
  toasts: [],
  contextMenu: null,
  quickLook: null,
  alert: null,
  externalApps: [],

  setPhase: (phase) => set({ phase, overlay: null, contextMenu: null }),

  launch(appId, props = {}) {
    const def = appFor(appId);
    if (!def) return;
    if (launchRedirect?.replaces(appId, props)) {
      launchRedirect.open(appId, props);
      return;
    }
    if (def.overlay) {
      get().toggleOverlay(def.overlay);
      return;
    }
    const { windows, order } = get();
    const mine = order.map((id) => windows[id]).filter((w) => w && w.appId === appId && live(w));
    if (def.single && mine.length) {
      const top = mine[mine.length - 1];
      if (Object.keys(props).length) get().setProps(top.id, props);
      get().focus(top.id);
      return top.id;
    }
    set((s) => ({ launching: { ...s.launching, [appId]: true } }));
    setTimeout(() => {
      set((s) => {
        const { [appId]: _done, ...rest } = s.launching;
        return { launching: rest };
      });
    }, 1300);
    return get().openWindow(appId, props);
  },

  openWindow(appId, props = {}) {
    const def = appFor(appId);
    if (!def || !def.load) return;
    if (launchRedirect?.replaces(appId, props)) {
      launchRedirect.open(appId, props);
      return;
    }
    const area = currentWorkArea();
    const { windows, currentSpace } = get();
    const w = Math.min(def.size.w, area.w - 40);
    const h = Math.min(def.size.h, area.h - 30);
    // Cascade like a Mac: a new window never lands exactly on top of another one.
    const others = Object.values(windows).filter((o) => live(o) && o.spaceId === currentSpace);
    const baseX = Math.round(area.x + (area.w - w) / 2);
    const baseY = Math.round(area.y + Math.max(10, (area.h - h) / 2.6));
    let offset = 0;
    while (offset < 24 * 8 && others.some((o) => Math.abs(o.x - (baseX + offset)) < 6 && Math.abs(o.y - (baseY + offset)) < 6)) offset += 24;
    const x = Math.min(baseX + offset, area.x + area.w - w);
    const y = Math.min(baseY + offset, area.y + area.h - h);
    const id = uid('win');
    const win: WindowState = {
      id,
      appId,
      title: def.name,
      x,
      y,
      w,
      h,
      spaceId: currentSpace,
      phase: 'opening',
      zoomed: false,
      fullscreen: false,
      hidden: false,
      props,
    };
    set((s) => ({
      windows: { ...s.windows, [id]: win },
      order: [...s.order, id],
      focusedId: id,
      overlay: s.overlay === 'desktop' ? null : s.overlay,
    }));
    return id;
  },

  activate(appId) {
    const def = appFor(appId);
    if (def?.overlay) {
      get().toggleOverlay(def.overlay);
      return;
    }
    const s = get();
    const mine = s.order.map((id) => s.windows[id]).filter((w) => w && w.appId === appId && live(w));
    if (!mine.length) {
      get().launch(appId);
      return;
    }
    if (mine.some((w) => w.hidden)) {
      set((st) => {
        const windows = { ...st.windows };
        for (const w of mine) windows[w.id] = { ...windows[w.id], hidden: false };
        return { windows };
      });
    }
    const here = mine.filter((w) => w.spaceId === s.currentSpace && w.phase !== 'minimized' && w.phase !== 'minimizing');
    if (here.length) {
      // Bring every window of the app forward, keeping their relative order.
      const ids = here.map((w) => w.id);
      set((st) => ({
        order: [...st.order.filter((id) => !ids.includes(id)), ...ids],
        focusedId: ids[ids.length - 1],
      }));
      return;
    }
    const elsewhere = mine.filter((w) => w.phase !== 'minimized' && w.phase !== 'minimizing');
    if (elsewhere.length) {
      get().focus(elsewhere[elsewhere.length - 1].id);
      return;
    }
    const recent = [...mine].sort((a, b) => (b.minimizedAt ?? 0) - (a.minimizedAt ?? 0))[0];
    get().restore(recent.id);
  },

  focus(id) {
    if (id === null) {
      set({ focusedId: null });
      return;
    }
    const w = get().windows[id];
    if (!w || !live(w)) return;
    if (w.phase === 'minimized' || w.phase === 'minimizing') {
      get().restore(id);
      return;
    }
    if (w.spaceId !== get().currentSpace) set({ currentSpace: w.spaceId });
    set((s) => ({
      order: [...s.order.filter((o) => o !== id), id],
      focusedId: id,
      windows: w.hidden ? { ...s.windows, [id]: { ...w, hidden: false } } : s.windows,
    }));
  },

  close(id, force = false) {
    const w = get().windows[id];
    if (!w || !live(w)) return;
    if (!force) {
      const guard = closeGuards.get(id);
      if (guard && !guard()) return;
    }
    closeGuards.delete(id);
    if (w.fullscreen) {
      // Leave the full-screen space first so the desktop doesn't stay empty.
      const home = w.homeSpace ?? get().spaces[0].id;
      set((s) => ({
        spaces: s.spaces.filter((sp) => sp.fullscreenWindow !== id),
        currentSpace: s.currentSpace === w.spaceId ? home : s.currentSpace,
      }));
    }
    set((s) => ({
      windows: { ...s.windows, [id]: { ...w, phase: 'closing' } },
      focusedId: s.focusedId === id ? topIn(s, s.currentSpace, id) : s.focusedId,
    }));
    setTimeout(() => get().remove(id), 220 * (settings().reduceMotion ? 0 : 1));
  },

  remove(id) {
    set((s) => {
      const { [id]: _gone, ...windows } = s.windows;
      const { [id]: _menus, ...menus } = s.menus;
      return { windows, menus, order: s.order.filter((o) => o !== id) };
    });
  },

  minimize(id) {
    const w = get().windows[id];
    if (!w || !onScreen(w) || w.fullscreen) return;
    set((s) => ({
      windows: { ...s.windows, [id]: { ...w, phase: 'minimizing', minimizedAt: Date.now() } },
      focusedId: s.focusedId === id ? topIn(s, s.currentSpace, id) : s.focusedId,
    }));
  },

  restore(id) {
    const w = get().windows[id];
    if (!w) return;
    set((s) => ({
      windows: {
        ...s.windows,
        [id]: { ...w, phase: 'restoring', spaceId: w.fullscreen ? w.spaceId : s.currentSpace, hidden: false },
      },
      order: [...s.order.filter((o) => o !== id), id],
      focusedId: id,
    }));
  },

  setPhaseOf(id, phase) {
    const w = get().windows[id];
    if (!w || w.phase === 'closing') return;
    set((s) => ({ windows: { ...s.windows, [id]: { ...w, phase } } }));
    if (phase === 'open') {
      set((s) => {
        if (!s.launching[w.appId]) return s;
        const { [w.appId]: _done, ...rest } = s.launching;
        return { launching: rest };
      });
    }
  },

  setBounds(id, r, tiled) {
    const w = get().windows[id];
    if (!w) return;
    const next: WindowState = { ...w, ...r, zoomed: false };
    if (tiled === false) {
      next.tiled = false;
      next.restore = undefined;
    }
    set((s) => ({ windows: { ...s.windows, [id]: next } }));
  },

  toggleZoom(id) {
    const w = get().windows[id];
    if (!w || w.fullscreen) return;
    if (w.zoomed && w.restore) {
      set((s) => ({ windows: { ...s.windows, [id]: { ...w, ...w.restore!, zoomed: false, restore: undefined } } }));
      return;
    }
    const def = appFor(w.appId);
    if (def?.resizable === false) return;
    const area = currentWorkArea();
    const m = settings().tilingMargins ? 8 : 0;
    const restore = w.tiled && w.restore ? w.restore : { x: w.x, y: w.y, w: w.w, h: w.h };
    set((s) => ({
      windows: { ...s.windows, [id]: { ...w, ...tileRect(area, 'fill', m), zoomed: true, tiled: false, restore } },
    }));
  },

  tile(id, tile) {
    const w = get().windows[id];
    if (!w || w.fullscreen) return;
    if (appFor(w.appId)?.resizable === false) return;
    const area = currentWorkArea();
    const m = settings().tilingMargins ? 8 : 0;
    const restore = w.restore ?? { x: w.x, y: w.y, w: w.w, h: w.h };
    set((s) => ({
      windows: { ...s.windows, [id]: { ...w, ...tileRect(area, tile, m), zoomed: false, tiled: true, restore } },
    }));
    get().focus(id);
  },

  toggleFullscreen(id) {
    const w = get().windows[id];
    if (!w || !live(w)) return;
    if (appFor(w.appId)?.resizable === false) return;
    if (!w.fullscreen) {
      const space: Space = { id: uid('space'), fullscreenWindow: id };
      set((s) => {
        const idx = s.spaces.findIndex((sp) => sp.id === w.spaceId);
        const spaces = [...s.spaces];
        spaces.splice(idx + 1, 0, space);
        return {
          spaces,
          currentSpace: space.id,
          windows: {
            ...s.windows,
            [id]: {
              ...w,
              fullscreen: true,
              homeSpace: w.spaceId,
              spaceId: space.id,
              restore: w.zoomed || w.tiled ? w.restore : { x: w.x, y: w.y, w: w.w, h: w.h },
            },
          },
          focusedId: id,
        };
      });
    } else {
      const home = get().spaces.some((sp) => sp.id === w.homeSpace) ? w.homeSpace! : get().spaces[0].id;
      set((s) => ({
        spaces: s.spaces.filter((sp) => sp.fullscreenWindow !== id),
        currentSpace: home,
        windows: {
          ...s.windows,
          [id]: { ...w, fullscreen: false, spaceId: home, ...(w.restore ?? {}), restore: undefined, zoomed: false, tiled: false },
        },
        focusedId: id,
      }));
    }
  },

  setTitle(id, title) {
    const w = get().windows[id];
    if (w && w.title !== title) set((s) => ({ windows: { ...s.windows, [id]: { ...w, title } } }));
  },

  setProps(id, props) {
    const w = get().windows[id];
    if (w) set((s) => ({ windows: { ...s.windows, [id]: { ...w, props: { ...w.props, ...props } } } }));
  },

  setMenus(id, menus) {
    set((s) => {
      if (!menus) {
        const { [id]: _m, ...rest } = s.menus;
        return { menus: rest };
      }
      return { menus: { ...s.menus, [id]: menus } };
    });
  },

  quitApp(appId) {
    const ids = Object.values(get().windows)
      .filter((w) => w.appId === appId && live(w))
      .map((w) => w.id);
    ids.forEach((id) => get().close(id));
  },

  hideApp(appId) {
    set((s) => {
      const windows = { ...s.windows };
      for (const w of Object.values(windows)) if (w.appId === appId) windows[w.id] = { ...w, hidden: true };
      const next = { ...s, windows };
      return { windows, focusedId: topIn(next, s.currentSpace) };
    });
  },

  hideOthers(appId) {
    set((s) => {
      const windows = { ...s.windows };
      for (const w of Object.values(windows)) if (w.appId !== appId) windows[w.id] = { ...w, hidden: true };
      return { windows };
    });
  },

  showAll() {
    set((s) => {
      const windows = { ...s.windows };
      for (const w of Object.values(windows)) if (w.hidden) windows[w.id] = { ...w, hidden: false };
      return { windows };
    });
  },

  switchSpace(id) {
    if (!get().spaces.some((s) => s.id === id)) return;
    set((s) => ({ currentSpace: id, focusedId: topIn(s, id) }));
  },

  addSpace() {
    set((s) => {
      const normal = s.spaces.filter((sp) => !sp.fullscreenWindow).length;
      if (normal >= 16) return s;
      return { spaces: [...s.spaces, { id: uid('space') }] };
    });
  },

  removeSpace(id) {
    const s = get();
    const space = s.spaces.find((sp) => sp.id === id);
    if (!space) return;
    if (space.fullscreenWindow) {
      get().toggleFullscreen(space.fullscreenWindow);
      return;
    }
    const normal = s.spaces.filter((sp) => !sp.fullscreenWindow);
    if (normal.length <= 1) return;
    const idx = normal.findIndex((sp) => sp.id === id);
    const target = normal[idx === 0 ? 1 : idx - 1].id;
    set((st) => {
      const windows = { ...st.windows };
      for (const w of Object.values(windows)) {
        if (w.spaceId === id) windows[w.id] = { ...w, spaceId: target };
        if (w.homeSpace === id) windows[w.id] = { ...windows[w.id], homeSpace: target };
      }
      return {
        windows,
        spaces: st.spaces.filter((sp) => sp.id !== id),
        currentSpace: st.currentSpace === id ? target : st.currentSpace,
      };
    });
  },

  moveToSpace(winId, spaceId) {
    const w = get().windows[winId];
    const space = get().spaces.find((s) => s.id === spaceId);
    if (!w || !space || space.fullscreenWindow || w.fullscreen) return;
    set((s) => ({
      windows: { ...s.windows, [winId]: { ...w, spaceId } },
      focusedId: s.focusedId === winId && spaceId !== s.currentSpace ? topIn(s, s.currentSpace, winId) : s.focusedId,
    }));
  },

  setOverlay: (overlay) => set({ overlay, contextMenu: null }),
  toggleOverlay: (o) => set((s) => ({ overlay: s.overlay === o ? null : o, contextMenu: null })),

  notify(n) {
    if (n.appId && settings().mutedApps.includes(n.appId)) return;
    const notice: Notice = { ...n, id: uid('note'), time: Date.now() };
    set((s) => ({
      notices: [notice, ...s.notices].slice(0, 50),
      toasts: settings().focusMode ? s.toasts : [...s.toasts, notice.id].slice(-4),
    }));
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t !== id) })),
  clearNotices: (appId) =>
    set((s) => ({ notices: appId ? s.notices.filter((n) => n.appId !== appId) : [], toasts: [] })),

  openContextMenu: (x, y, items) => set({ contextMenu: { x, y, items } }),
  closeContextMenu: () => set({ contextMenu: null }),
  setQuickLook: (quickLook) => set({ quickLook }),
  showAlert: (alert) => set({ alert }),
  setExternalApps: (externalApps) => set({ externalApps }),
}));

export const sys = () => useSystem.getState();

/** The app whose menus show in the menu bar. Finder when the desktop is focused. */
export function activeAppId(s: Pick<SystemState, 'focusedId' | 'windows'>): string {
  const w = s.focusedId ? s.windows[s.focusedId] : null;
  return w ? w.appId : 'finder';
}

/** Running apps, most recently used first. Finder is always running, unless File Explorer stands in for it. */
export function runningApps(s: Pick<SystemState, 'order' | 'windows'>): string[] {
  const seen: string[] = [];
  for (let i = s.order.length - 1; i >= 0; i--) {
    const w = s.windows[s.order[i]];
    if (w && live(w) && !seen.includes(w.appId)) seen.push(w.appId);
  }
  if (!seen.includes('finder') && !launchRedirect?.replaces('finder')) seen.push('finder');
  return seen;
}
