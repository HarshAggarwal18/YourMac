/**
 * Other apps' windows (Chrome, Word, ...), as the native helper reports them.
 *
 * YourMac treats them like its own apps: they get a Dock icon with a running
 * dot, appear in the app switcher and Mission Control, and the menu bar shows
 * the name of the one in front. Everything here comes from real Windows
 * windows; nothing is simulated.
 */
import { create } from 'zustand';
import { native, type ExternalApp, type ExternalWindowInfo } from '../../system/native';
import { useSystem } from '../../system/store';

const desktop = () => native!.desktop!;

interface ExternalState {
  windows: Record<number, ExternalWindowInfo>;
  /** External windows, most recently active first. */
  mru: number[];
  /** The external window in front, or null when YourMac (or nothing) is in front. */
  front: number | null;
  /** The last external window that was in front (kept while YourMac has focus). */
  lastFront: number | null;
  icons: Record<string, string | null>;
  set: (patch: Partial<Omit<ExternalState, 'set'>>) => void;
}

export const useExternal = create<ExternalState>()((set) => ({
  windows: {},
  mru: [],
  front: null,
  lastFront: null,
  icons: {},
  set: (patch) => set(patch),
}));

// ------------------------------------------------------------ apps

export interface ExtApp {
  /** Stable id: the Store app id, or the program path. */
  key: string;
  name: string;
  exe: string;
  /** Windows of the app, most recently active first. */
  windows: ExternalWindowInfo[];
  /** The installed app (from native.apps.list) it was matched to, if any. Pins, names and icons come from it. */
  shortcut?: ExternalApp;
}

export const appKeyOf = (w: Pick<ExternalWindowInfo, 'aumid' | 'exe' | 'pid'>) => (w.aumid || w.exe || `pid:${w.pid}`).toLowerCase();

const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** "Name_<13-character publisher id>!App" -> the two parts of a Store package family. */
function packageFamily(aumid: string | undefined): { name: string; publisher: string } | null {
  const m = aumid ? /^([^_!\\]+)_([a-z0-9]{13})!/i.exec(aumid) : null;
  return m ? { name: m[1].toLowerCase(), publisher: m[2].toLowerCase() } : null;
}

/**
 * The installed app a window belongs to. By app id first (Store apps and
 * programs that set one), then the exact program path, then the Store package
 * folder the program runs from (packaged desktop apps such as Windows Terminal
 * rarely tag their windows), then the program's file name.
 */
export function matchInstalledApp(w: Pick<ExternalWindowInfo, 'aumid' | 'exe'>, apps: readonly ExternalApp[]): ExternalApp | undefined {
  const id = w.aumid?.toLowerCase();
  if (id) {
    const hit = apps.find((a) => a.aumid && a.aumid.toLowerCase() === id);
    if (hit) return hit;
  }
  const exe = w.exe.toLowerCase();
  if (!exe) return;
  const byPath = apps.find((a) => a.exe && a.exe.toLowerCase() === exe);
  if (byPath) return byPath;
  // Packages install to ...\WindowsApps\<Name>_<version>_<arch>_<resource>_<publisher>\.
  const folders = exe.split(/[\\/]/).slice(0, -1);
  const packaged = apps.find((a) => {
    const fam = a.kind === 'packaged' || !a.kind ? packageFamily(a.aumid) : null;
    return !!fam && folders.some((f) => f.startsWith(`${fam.name}_`) && f.endsWith(`_${fam.publisher}`));
  });
  if (packaged) return packaged;
  const file = base(exe);
  return apps.find((a) => a.exe && base(a.exe).toLowerCase() === file && a.kind !== 'web');
}

/** A readable app name: the installed app's name, else the window or program name. */
export function appNameOf(w: ExternalWindowInfo, shortcut?: ExternalApp): string {
  if (shortcut) return shortcut.name;
  const file = base(w.exe).replace(/\.exe$/i, '');
  // Store apps run inside ApplicationFrameHost; their window title is the app's name.
  if (!file || /^applicationframehost$/i.test(file)) return w.title.split(' - ').pop() || w.title || 'App';
  return file.charAt(0).toUpperCase() + file.slice(1);
}

export function groupApps(windows: Record<number, ExternalWindowInfo>, mru: number[], shortcuts: ExternalApp[]): ExtApp[] {
  const rank = new Map(mru.map((h, i) => [h, i]));
  const list = Object.values(windows).sort((a, b) => (rank.get(a.hwnd) ?? 1e9) - (rank.get(b.hwnd) ?? 1e9));
  const byKey = new Map<string, ExtApp>();
  for (const w of list) {
    const key = appKeyOf(w);
    let app = byKey.get(key);
    if (!app) {
      const shortcut = matchInstalledApp(w, shortcuts);
      app = { key, name: appNameOf(w, shortcut), exe: w.exe, windows: [], shortcut };
      byKey.set(key, app);
    }
    app.windows.push(w);
  }
  return [...byKey.values()];
}

let cache: { w: unknown; m: unknown; s: unknown; v: ExtApp[] } | null = null;
/** Running external apps, most recently used first. */
export function externalApps(): ExtApp[] {
  const { windows, mru } = useExternal.getState();
  const shortcuts = useSystem.getState().externalApps;
  if (!cache || cache.w !== windows || cache.m !== mru || cache.s !== shortcuts) cache = { w: windows, m: mru, s: shortcuts, v: groupApps(windows, mru, shortcuts) };
  return cache.v;
}

export function useExternalApps(): ExtApp[] {
  useExternal((s) => s.windows);
  useExternal((s) => s.mru);
  useSystem((s) => s.externalApps);
  return externalApps();
}

export function frontApp(): ExtApp | undefined {
  const { front } = useExternal.getState();
  if (front === null) return;
  return externalApps().find((a) => a.windows.some((w) => w.hwnd === front));
}

// ------------------------------------------------------------ icons

const pending = new Set<string>();
/** The icon of an app's program (a data URL), fetched once. */
export function iconOf(app: ExtApp): string | undefined {
  if (app.shortcut?.icon) return app.shortcut.icon;
  const exe = app.exe;
  if (!exe) return;
  const icons = useExternal.getState().icons;
  if (exe in icons) return icons[exe] ?? undefined;
  if (!pending.has(exe)) {
    pending.add(exe);
    void desktop()
      .icon(exe)
      .catch(() => null)
      .then((url) => {
        pending.delete(exe);
        useExternal.getState().set({ icons: { ...useExternal.getState().icons, [exe]: url } });
      });
  }
  return undefined;
}

// ------------------------------------------------------------ actions

const call = (cmd: string, args: Record<string, unknown>) => desktop().helper(cmd, args).catch((err: Error) => console.warn(`[external] ${cmd}: ${err.message}`));

export const focusWindow = (hwnd: number) => call('window.focus', { hwnd });
export const minimizeWindow = (hwnd: number) => call('window.minimize', { hwnd });
export const closeWindow = (hwnd: number) => call('window.close', { hwnd });
export const zoomWindow = (hwnd: number) => call('window.zoom', { hwnd });

/**
 * Clicking an app's Dock icon: bring its most recent window forward, or
 * un-minimize it. With `toggle`, clicking the app that is already in front
 * minimizes its windows.
 */
export async function activateApp(app: ExtApp, toggle: boolean) {
  const visible = app.windows.filter((w) => !w.minimized);
  const front = useExternal.getState().front;
  const isFront = app.windows.some((w) => w.hwnd === front);
  if (import.meta.env.DEV) console.info(`[dock] ${app.name}: front ${front}, windows ${app.windows.map((w) => `${w.hwnd}${w.minimized ? ' (minimized)' : ''}`).join(', ')}`);
  if (toggle && isFront && visible.length) {
    for (const w of visible) await minimizeWindow(w.hwnd);
    return;
  }
  const target = visible[0] ?? app.windows[0];
  if (!target) return;
  if (target.minimized) await call('window.restore', { hwnd: target.hwnd });
  const r = await focusWindow(target.hwnd);
  if (import.meta.env.DEV) console.info(`[dock] focus ${target.hwnd}: ${JSON.stringify(r)}`);
}

/** Hide (minimize) every window of an app. Windows has no app-level hide. */
export async function hideApp(app: ExtApp) {
  for (const w of app.windows) if (!w.minimized) await minimizeWindow(w.hwnd);
}

/** Ask each window of the app to close, as if its close button was clicked. */
export async function quitApp(app: ExtApp) {
  for (const w of app.windows) await closeWindow(w.hwnd);
}

// ------------------------------------------------------------ events

function upsert(info: ExternalWindowInfo) {
  const st = useExternal.getState();
  const mru = st.mru.includes(info.hwnd) ? st.mru : [...st.mru, info.hwnd];
  st.set({ windows: { ...st.windows, [info.hwnd]: info }, mru });
}

function remove(hwnd: number) {
  const st = useExternal.getState();
  if (!(hwnd in st.windows)) return;
  const { [hwnd]: _gone, ...windows } = st.windows;
  st.set({
    windows,
    mru: st.mru.filter((h) => h !== hwnd),
    front: st.front === hwnd ? null : st.front,
    lastFront: st.lastFront === hwnd ? null : st.lastFront,
  });
}

const DESKTOP_CLASSES = new Set(['Progman', 'WorkerW']);

function onForeground(d: { hwnd: number; own: boolean; className: string; app: ExternalWindowInfo | null }) {
  const st = useExternal.getState();
  if (d.own) {
    if (st.front !== null) st.set({ front: null });
    return;
  }
  if (d.app) {
    upsert(d.app);
    const cur = useExternal.getState();
    cur.set({ front: d.app.hwnd, lastFront: d.app.hwnd, mru: [d.app.hwnd, ...cur.mru.filter((h) => h !== d.app!.hwnd)] });
    // Another app is in front: no YourMac window is the key window.
    if (useSystem.getState().focusedId) useSystem.getState().focus(null);
    return;
  }
  if (DESKTOP_CLASSES.has(d.className)) st.set({ front: null, lastFront: null });
}

export function startExternal(): () => void {
  let live = true;
  void desktop()
    .helper('windows.list', {})
    .then((list: ExternalWindowInfo[]) => {
      if (!live || !Array.isArray(list)) return;
      // Listed top to bottom, which is a good first guess at recency.
      const windows: Record<number, ExternalWindowInfo> = {};
      for (const w of list) windows[w.hwnd] = w;
      useExternal.getState().set({ windows, mru: list.map((w) => w.hwnd) });
    })
    .catch((err: Error) => console.warn(`[external] windows.list: ${err.message}`));
  const off = desktop().onEvent((evt) => {
    if (evt.type !== 'helper') return;
    const d = evt.data;
    switch (evt.event) {
      case 'window.created':
      case 'window.changed':
        upsert(d as ExternalWindowInfo);
        break;
      case 'window.destroyed':
        remove((d as { hwnd: number }).hwnd);
        break;
      case 'foreground':
        onForeground(d);
        break;
      default:
        break;
    }
  });
  return () => {
    live = false;
    off();
  };
}
