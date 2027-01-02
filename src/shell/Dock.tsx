import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isInternalAppShown } from '../apps/availability';
import { appFor } from '../apps/registry';
import { AppIcon, FileIcon, FolderIcon, NativeAppIcon } from '../icons/AppIcon';
import { iconMenuItems } from '../icons/custom/actions';
import { builtinSubject, fromExtApp, fromExternal, type IconSubject } from '../icons/custom/subject';
import { launchApp, useAppLaunch } from '../system/appLaunch';
import { fs, onFsChange, paths, type FsEntry } from '../system/fs';
import { isShellMode, isWindowsApp, native, type ExternalApp } from '../system/native';
import { useRealApps } from '../system/realApps';
import { useSettings } from '../system/settings';
import { runningApps, sys, useSystem } from '../system/store';
import { fromScreen, toScreen, useSurface, useSurfaceWindow, winOf } from '../system/surface';
import type { MenuItem, Rect } from '../system/types';
import { layoutBox, notifyDockChanged, registerDock, tileRect, type DockLayout, type DockTileInfo } from './dockLayout';
import { openEntry } from './open';
import { registerDockTarget } from './motion';
import {
  activateApp,
  closeWindow,
  hideApp,
  iconOf,
  programPathOf,
  quitApp,
  restoreWindow,
  showWindow,
  useExternal,
  useExternalApps,
  type ExtApp,
} from './native/external';
import { useMiniShots } from './native/genie';
import { showAppExpose, useShell } from './shellState';
import './dock.css';

type DockItem =
  | { kind: 'app'; key: string; appId: string; pinned: boolean }
  /** An installed Windows app: pinned, or (temp) shown while it starts. `app` once it has windows. */
  | { kind: 'external'; key: string; ext: ExternalApp; app?: ExtApp; temp?: boolean }
  | { kind: 'extapp'; key: string; app: ExtApp }
  | { kind: 'extwin'; key: string; hwnd: number; app: ExtApp; title: string }
  | { kind: 'sep'; key: string }
  | { kind: 'folder'; key: string; name: string; path: string; symbol: string }
  | { kind: 'window'; key: string; windowId: string; appId: string }
  | { kind: 'trash'; key: string };

const PAD = 4;
const SEP = 13; // .dock-sep width in dock.css

/** Starts a Windows app from its Dock icon (it bounces until its first window); a failure (uninstalled since) becomes a notification. */
function launchExternal(target: string, name: string) {
  launchApp(target).catch((err: Error) => sys().notify({ appId: 'finder', title: `“${name}” couldn’t be opened`, body: err.message }));
}

/** What a tile stands for, for the Genie's "which tile does this window go into". */
function tileInfo(it: DockItem): DockTileInfo {
  switch (it.kind) {
    case 'app':
      return { key: it.key, kind: it.kind, appId: it.appId };
    case 'external':
      return { key: it.key, kind: it.kind, target: it.ext.target, extKey: it.app?.key };
    case 'extapp':
      return { key: it.key, kind: it.kind, extKey: it.app.key, target: it.app.shortcut?.target };
    case 'extwin':
      return { key: it.key, kind: it.kind, hwnd: it.hwnd, extKey: it.app.key };
    case 'window':
      return { key: it.key, kind: it.kind, windowId: it.windowId, appId: it.appId };
    default:
      return { key: it.key, kind: it.kind };
  }
}

/** The installed app files can be opened with from this tile (Windows only). */
function openWithTarget(it: DockItem): ExternalApp | undefined {
  if (!isWindowsApp || !native?.apps.openWith) return undefined;
  if (it.kind === 'external') return it.ext;
  if (it.kind === 'extapp') return it.app.shortcut;
  return undefined;
}

const notifyFailure = (title: string) => (err: Error) => sys().notify({ appId: 'finder', title, body: err.message });

/** Menu items after a separator, or nothing. */
const withSeparator = (items: MenuItem[]): MenuItem[] => (items.length ? [{ separator: true }, ...items] : []);

/** Magnification falloff: a raised cosine over `range` pixels either side. */
export function magnify(distance: number, range: number): number {
  if (distance >= range) return 0;
  return (Math.cos((Math.PI * distance) / range) + 1) / 2;
}

export function Dock() {
  const pinned = useSettings((s) => s.dockPinned);
  const size = useSettings((s) => s.dockSize);
  const magnification = useSettings((s) => s.dockMagnification);
  const maxSize = useSettings((s) => s.dockMagnifiedSize);
  const position = useSettings((s) => s.dockPosition);
  const autohide = useSettings((s) => s.dockAutohide);
  const showIndicators = useSettings((s) => s.showIndicators);
  const showRecents = useSettings((s) => s.showRecents);
  const toIcon = useSettings((s) => s.minimizeToAppIcon);
  const windows = useSystem((s) => s.windows);
  const order = useSystem((s) => s.order);
  const launching = useSystem((s) => s.launching);
  const overlay = useSystem((s) => s.overlay);
  const fullscreenActive = useSystem((s) => s.spaces.find((sp) => sp.id === s.currentSpace)?.fullscreenWindow);
  const externalApps = useSystem((s) => s.externalApps);
  // Which built-in copies the person's real apps replace (Windows desktop app).
  const realAppsLoaded = useRealApps((s) => s.loaded);
  const defaultBrowser = useRealApps((s) => s.browser);
  // Other apps' windows (shell mode with the Windows helper; empty otherwise).
  const running3p = useExternalApps();
  const front3p = useExternal((s) => s.front);
  const minimizedAt3p = useExternal((s) => s.minimizedAt);
  useExternal((s) => s.icons);
  // Windows apps that are starting (they bounce until their first window appears).
  const launchingExt = useAppLaunch((s) => s.launching);
  const shots = useMiniShots();
  const clickMinimizes = useSettings((s) => s.dockClickMinimizes);
  const [trashFull, setTrashFull] = useState(false);
  const stack = useShell((s) => s.dockStack);
  const setStack = (fn: (s: { path: string; x: number; y: number } | null) => { path: string; x: number; y: number } | null) =>
    useShell.getState().set({ dockStack: fn(useShell.getState().dockStack) });
  const surface = useSurface();
  const win = useSurfaceWindow();
  const [revealed, setRevealed] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  // The Windows app tile a file is being dragged over (it darkens, like a Mac).
  const [dropKey, setDropKey] = useState<string | null>(null);

  const running = useMemo(() => runningApps({ order, windows }), [order, windows]);
  const vertical = position !== 'bottom';

  const items: DockItem[] = useMemo(() => {
    // Pinned items in the order the person put them, built-in and Windows apps alike.
    const list: DockItem[] = [];
    const byTarget = new Map(externalApps.map((a) => [a.target, a]));
    const pinnedTargets = new Set<string>();
    for (const p of pinned) {
      if (p.startsWith('ext:')) {
        const ext = byTarget.get(p.slice(4));
        if (!ext) continue;
        pinnedTargets.add(ext.target);
        const app = running3p.find((r) => r.shortcut?.target === ext.target);
        list.push({ kind: 'external', key: p, ext, app });
      } else if (appFor(p) && isInternalAppShown(p)) {
        list.push({ kind: 'app', key: `app:${p}`, appId: p, pinned: true });
      }
    }
    const extra = running.filter((id) => !pinned.includes(id) && appFor(id) && !appFor(id)?.hidden);
    if (extra.length && showRecents) {
      list.push({ kind: 'sep', key: 'sep-running' });
      for (const id of extra) list.push({ kind: 'app', key: `app:${id}`, appId: id, pinned: false });
    }
    const others = running3p.filter((r) => !(r.shortcut && pinnedTargets.has(r.shortcut.target)));
    // An app that is starting and not in the Dock gets a tile at the end of the app section, as on a Mac.
    const runningTargets = new Set(running3p.map((r) => r.shortcut?.target).filter(Boolean));
    const starting = Object.keys(launchingExt)
      .filter((t) => !pinnedTargets.has(t) && !runningTargets.has(t))
      .map((t) => byTarget.get(t))
      .filter((a): a is ExternalApp => !!a);
    if (others.length || starting.length) {
      if (!list.some((i) => i.key === 'sep-running')) list.push({ kind: 'sep', key: 'sep-running' });
      for (const app of others) list.push({ kind: 'extapp', key: `ext-run:${app.key}`, app });
      for (const ext of starting) list.push({ kind: 'external', key: `ext-launch:${ext.target}`, ext, temp: true });
    }
    list.push({ kind: 'sep', key: 'sep-end' });
    list.push({ kind: 'folder', key: 'downloads', name: 'Downloads', path: fs.dirs.downloads, symbol: 'downloads' });
    if (!toIcon) {
      // Minimized windows, YourMac's and Windows apps' alike, in the order they
      // were minimized: a new one always lands just before the Trash.
      const minimized: { at: number; item: DockItem }[] = [];
      for (const w of Object.values(windows)) {
        if (w.phase === 'minimized' || w.phase === 'minimizing' || (w.phase === 'restoring' && w.minimizedAt))
          minimized.push({ at: w.minimizedAt ?? 0, item: { kind: 'window', key: `win:${w.id}`, windowId: w.id, appId: w.appId } });
      }
      for (const app of running3p) {
        for (const w of app.windows)
          if (w.minimized) minimized.push({ at: minimizedAt3p[w.hwnd] ?? 0, item: { kind: 'extwin', key: `extwin:${w.hwnd}`, hwnd: w.hwnd, app, title: w.title || app.name } });
      }
      minimized.sort((a, b) => a.at - b.at);
      for (const m of minimized) list.push(m.item);
    }
    list.push({ kind: 'trash', key: 'trash' });
    return list;
    // realAppsLoaded and defaultBrowser change what isInternalAppShown answers.
  }, [pinned, running, showRecents, windows, toIcon, externalApps, running3p, launchingExt, minimizedAt3p, realAppsLoaded, defaultBrowser]);

  // Trash icon reflects whether the Trash has items.
  useEffect(() => {
    const check = () => {
      if (fs.kind === 'native') return;
      void fs
        .list(fs.dirs.trash)
        .then((l) => setTrashFull(l.length > 0))
        .catch(() => undefined);
    };
    void fs.ready().then(check);
    return onFsChange((dirs) => {
      if ([...dirs].some((d) => d.startsWith(fs.dirs.trash))) check();
    });
  }, []);

  // ---------- magnification ----------
  const dockRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const pointer = useRef<number | null>(null);
  const amount = useRef(0);
  const raf = useRef(0);

  const restLayout = () => {
    // Centres of each item along the dock at rest, measured from the dock start.
    const centres: { key: string; c: number; w: number; sep: boolean }[] = [];
    let x = PAD;
    for (const it of items) {
      const w = it.kind === 'sep' ? SEP : size;
      centres.push({ key: it.key, c: x + w / 2, w, sep: it.kind === 'sep' });
      x += w;
    }
    return { centres, total: x + PAD };
  };

  const apply = () => {
    const dock = dockRef.current;
    if (!dock) return;
    const { centres, total } = restLayout();
    const range = size * 3.2;
    const extra = maxSize - size;
    const p = pointer.current;
    let leftExtra = 0;
    let allExtra = 0;
    for (const c of centres) {
      const el = itemRefs.current.get(c.key);
      if (!el) continue;
      if (c.sep) continue;
      const f = p === null || !magnification ? 0 : magnify(Math.abs(p - c.c), range);
      const grow = extra * f * amount.current;
      const s = size + grow;
      el.style.setProperty('--s', `${s.toFixed(2)}px`);
      allExtra += grow;
      if (p !== null) {
        // Portion of this item's growth that lies before the pointer.
        const frac = Math.min(1, Math.max(0, (p - (c.c - c.w / 2)) / c.w));
        leftExtra += grow * frac;
      }
    }
    // Shift so the icon under the pointer stays under the pointer.
    const shift = p === null ? 0 : allExtra / 2 - leftExtra;
    dock.style.setProperty('--shift', `${shift.toFixed(2)}px`);
    dock.style.setProperty('--rest', `${total}px`);
  };

  const loop = () => {
    const target = pointer.current === null ? 0 : 1;
    const diff = target - amount.current;
    amount.current += diff * 0.24;
    if (Math.abs(diff) < 0.004) amount.current = target;
    apply();
    if (amount.current !== target) raf.current = requestAnimationFrame(loop);
    else raf.current = 0;
  };
  const kick = () => {
    if (!raf.current) raf.current = requestAnimationFrame(loop);
  };

  useLayoutEffect(() => {
    apply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, size, maxSize, magnification, position]);

  // ---------- rest layout, for the Genie of real windows ----------
  const wrapRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ items, size, position });
  latest.current = { items, size, position };

  /** Where every tile is at rest, in screen coordinates (see dockLayout.ts). */
  const measure = (): DockLayout | null => {
    const wrap = wrapRef.current;
    const bg = dockRef.current?.querySelector<HTMLElement>('.dock-bg');
    if (!wrap || !bg || !wrap.isConnected) return null;
    const { items: list, size: tile, position: side } = latest.current;
    // Layout boxes ignore transforms: the magnification shift, and the slide of a hidden Dock.
    const w = layoutBox(wrap);
    const b = layoutBox(bg);
    if (!w.w || !w.h || !b.w) return null;
    const o = toScreen(win, 0, 0);
    const bottom = side === 'bottom';
    const trash = list.findIndex((i) => i.kind === 'trash');
    const end = list.findIndex((i) => i.key === 'sep-end');
    return {
      displayId: surface.displayId,
      side,
      size: tile,
      pad: PAD,
      lengths: list.map((i) => (i.kind === 'sep' ? SEP : tile)),
      tiles: list.map(tileInfo),
      // The Dock is centred in its wrapper; the tiles sit PAD inside the background.
      centre: bottom ? o.x + w.x + w.w / 2 : o.y + w.y + w.h / 2,
      cross: bottom ? o.y + b.y + PAD : o.x + b.x + PAD,
      windowInsert: trash < 0 ? list.length : trash,
      appInsert: end < 0 ? list.length : end,
    };
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  /** The rest rect of one of this Dock's tiles. */
  const restRectOf = (key: string): Rect | null => {
    const l = measure();
    const i = l ? l.tiles.findIndex((t) => t.key === key) : -1;
    return l && i >= 0 ? tileRect(l, i) : null;
  };

  useEffect(() => registerDock(surface.displayId, () => measureRef.current()), [surface.displayId]);
  useLayoutEffect(() => notifyDockChanged(), [items, size, position]);
  useEffect(() => {
    const changed = () => notifyDockChanged();
    win.addEventListener('resize', changed);
    return () => win.removeEventListener('resize', changed);
  }, [win]);

  const onMove = (e: React.PointerEvent) => {
    const dock = dockRef.current;
    if (!dock || dragKey) return;
    const r = dock.getBoundingClientRect();
    const shift = parseFloat(dock.style.getPropertyValue('--shift') || '0');
    // Convert the pointer to rest-layout coordinates.
    const { total } = restLayout();
    const restStart = vertical ? r.top + r.height / 2 - total / 2 - shift : r.left + r.width / 2 - total / 2 - shift;
    const along = vertical ? e.clientY : e.clientX;
    pointer.current = along - restStart - shift;
    if (amount.current < 1) kick();
    else apply();
  };
  const onLeave = () => {
    pointer.current = null;
    kick();
    if (autohide) setRevealed(false);
  };

  // ---------- autohide ----------
  useEffect(() => {
    if (!autohide && !fullscreenActive) return;
    const onMoveDoc = (e: PointerEvent) => {
      const edge =
        position === 'bottom' ? e.clientY >= win.innerHeight - 3 : position === 'left' ? e.clientX <= 3 : e.clientX >= win.innerWidth - 3;
      if (edge) setRevealed(true);
    };
    win.addEventListener('pointermove', onMoveDoc);
    return () => win.removeEventListener('pointermove', onMoveDoc);
  }, [autohide, fullscreenActive, position, win]);

  // Shell mode: the pointer can leave the Dock's window without a pointerleave.
  useEffect(() => {
    const reset = () => onLeave();
    win.addEventListener('yourmac:dock-leave', reset);
    return () => win.removeEventListener('yourmac:dock-leave', reset);
  });

  const hiddenDock = ((autohide || !!fullscreenActive) && !revealed && !stack) || overlay === 'launchpad';

  // ---------- actions ----------
  const clickApp = (appId: string) => {
    const s = sys();
    const focused = s.focusedId ? s.windows[s.focusedId] : null;
    if (clickMinimizes && focused?.appId === appId && front3p === null) {
      // The app is already in front: put its windows away, like a taskbar.
      const mine = Object.values(s.windows).filter((w) => w.appId === appId && w.spaceId === s.currentSpace && w.phase === 'open' && !w.hidden);
      if (mine.length) {
        mine.forEach((w) => s.minimize(w.id));
        return;
      }
    }
    s.activate(appId);
  };

  const togglePin = (key: string, on: boolean) => {
    const set = useSettings.getState();
    set.set({ dockPinned: on ? [...set.dockPinned.filter((p) => p !== key), key] : set.dockPinned.filter((p) => p !== key) });
  };

  /** "Show in File Explorer": the app's program, when it is known. */
  const revealItem = (exe: string | undefined): MenuItem[] =>
    exe && native?.apps.reveal
      ? [{ label: 'Show in File Explorer', action: () => void native!.apps.reveal(exe).catch(notifyFailure('Couldn’t show the app in File Explorer')) }]
      : [];

  /** A running Windows app: its windows, App Exposé, Options, Hide and Quit. */
  const externalMenu = (app: ExtApp, pinnedKey?: string): MenuItem[] => {
    const items: MenuItem[] = app.windows.map((w) => ({
      label: w.title || app.name,
      checked: w.hwnd === front3p,
      action: () => void showWindow(w),
    }));
    if (items.length) items.push({ separator: true });
    // App Exposé only shows windows that are on screen.
    if (app.windows.some((w) => !w.minimized)) items.push({ label: 'Show All Windows', action: () => showAppExpose({ kind: 'ext', key: app.key }, sys().setOverlay) });
    const key = pinnedKey ?? (app.shortcut ? `ext:${app.shortcut.target}` : undefined);
    const options: MenuItem[] = [
      ...(key ? [{ label: 'Keep in Dock', checked: !!pinnedKey, action: () => togglePin(key, !pinnedKey) }] : []),
      ...revealItem(programPathOf(app.shortcut, app.exe)),
      ...withSeparator(iconMenuItems(fromExtApp(app))),
    ];
    if (options.length) items.push({ label: 'Options', submenu: options });
    items.push(
      { separator: true },
      { label: 'Hide', action: () => void hideApp(app) },
      { label: 'Quit', action: () => void quitApp(app) },
    );
    return items;
  };

  /** A Windows app in the Dock that is not running (pinned, or still starting). */
  const installedMenu = (it: Extract<DockItem, { kind: 'external' }>): MenuItem[] => {
    const reveal = [...revealItem(programPathOf(it.ext)), ...withSeparator(iconMenuItems(fromExternal(it.ext)))];
    if (it.temp) return [{ label: 'Options', submenu: [{ label: 'Keep in Dock', checked: false, action: () => togglePin(`ext:${it.ext.target}`, true) }, ...reveal] }];
    return [
      { label: 'Options', submenu: [{ label: 'Remove from Dock', action: () => togglePin(it.key, false) }, ...reveal] },
      { separator: true },
      { label: 'Open', action: () => launchExternal(it.ext.target, it.ext.name) },
    ];
  };

  const appMenu = (appId: string, pinnedItem: boolean): MenuItem[] => {
    const s = sys();
    const def = appFor(appId);
    const wins = s.order.map((id) => s.windows[id]).filter((w) => w && w.appId === appId && w.phase !== 'closing');
    const isRunning = wins.length > 0 || appId === 'finder';
    const items: MenuItem[] = wins.map((w) => ({ label: w.title, checked: s.focusedId === w.id, action: () => s.focus(w.id) }));
    if (items.length) items.push({ separator: true });
    if (def?.load && !def.single) items.push({ label: 'New Window', action: () => s.openWindow(appId) });
    if (def?.load && !def.single) items.push({ separator: true });
    items.push({
      label: 'Options',
      submenu: [
        {
          label: 'Keep in Dock',
          checked: pinnedItem,
          action: () => {
            const set = useSettings.getState();
            set.set({ dockPinned: pinnedItem ? set.dockPinned.filter((p) => p !== appId) : [...set.dockPinned, appId] });
          },
        },
        // Windows' Apps folder does not hold YourMac's own apps.
        ...(isWindowsApp ? [] : [{ label: 'Show in Finder', action: () => s.launch('finder', { path: '/Applications' }) }]),
        ...withSeparator(iconMenuItems(builtinSubject(appId))),
      ],
    });
    if (isRunning) {
      items.push({ separator: true });
      items.push({ label: 'Show All Windows', action: () => showAppExpose({ kind: 'int', appId }, s.setOverlay) });
      items.push({ label: 'Hide', action: () => s.hideApp(appId) });
      if (appId !== 'finder') items.push({ label: 'Quit', action: () => s.quitApp(appId) });
    } else if (!def?.overlay) {
      items.push({ separator: true }, { label: 'Open', action: () => s.launch(appId) });
    }
    return items;
  };

  const onContext = (it: DockItem) => (e: React.MouseEvent) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const s = sys();
    let menu: MenuItem[] = [];
    if (it.kind === 'app') menu = appMenu(it.appId, it.pinned);
    else if (it.kind === 'external' && it.app) menu = externalMenu(it.app, it.temp ? undefined : it.key);
    else if (it.kind === 'external') menu = installedMenu(it);
    else if (it.kind === 'extapp') menu = externalMenu(it.app);
    else if (it.kind === 'extwin')
      menu = [
        { label: 'Restore', action: () => void restoreWindow(it.hwnd, restRectOf(it.key) ?? undefined) },
        { label: 'Close', action: () => void closeWindow(it.hwnd) },
      ];
    else if (it.kind === 'trash')
      menu = [
        { label: 'Open', action: () => s.launch('finder', { path: fs.dirs.trash }) },
        { label: 'Empty Trash', disabled: fs.kind !== 'native' && !trashFull, action: () => void import('../system/menus').then((m) => m.confirmEmptyTrash()) },
      ];
    else if (it.kind === 'folder') menu = [{ label: `Open "${it.name}"`, action: () => s.launch('finder', { path: it.path }) }];
    else if (it.kind === 'window') menu = [{ label: 'Restore', action: () => s.restore(it.windowId) }, { label: 'Close', action: () => s.close(it.windowId) }];
    const x = vertical ? (position === 'left' ? r.right + 8 : r.left - 200) : r.left;
    const y = vertical ? r.top : r.top - 10 - (menu.length * 22 + 10);
    const p = toScreen(winOf(e.currentTarget), x, isShellMode ? y : Math.max(30, y));
    s.openContextMenu(p.x, p.y, menu);
  };

  // Drag pinned apps to reorder, or out of the Dock to remove them.
  const startDrag = (it: DockItem) => (e: React.PointerEvent) => {
    if (e.button !== 0 || (it.kind !== 'app' && it.kind !== 'external') || (it.kind === 'app' && !it.pinned) || (it.kind === 'external' && it.temp)) return;
    const el = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    const id = it.kind === 'app' ? it.appId : it.key;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!started && Math.hypot(dx, dy) > 8) {
        started = true;
        setDragKey(it.key);
        useShell.getState().set({ dockDragging: true });
        el.setPointerCapture(ev.pointerId);
      }
      if (!started) return;
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      const away = vertical ? Math.abs(dx) > 90 : dy < -90;
      el.classList.toggle('removing', away);
      // Reorder by comparing with siblings' centres.
      const list = useSettings.getState().dockPinned;
      const siblings = list
        .map((p) => ({ p, el: itemRefs.current.get(p.startsWith('ext:') ? p : `app:${p}`) }))
        .filter((x) => x.el && x.p !== id);
      const along = vertical ? ev.clientY : ev.clientX;
      let idx = 0;
      for (const sib of siblings) {
        const r = sib.el!.getBoundingClientRect();
        const c = vertical ? r.top + r.height / 2 : r.left + r.width / 2;
        if (along > c) idx++;
      }
      // Pins that are not drawn (an app that is not installed) keep their place
      // in the list, so the drop is recorded as "before this pin".
      el.dataset.dropBefore = siblings[idx]?.p ?? '';
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      if (!started) return;
      ev.stopPropagation();
      el.style.transform = '';
      setDragKey(null);
      useShell.getState().set({ dockDragging: false });
      const set = useSettings.getState();
      const list = set.dockPinned.filter((p) => p !== id);
      if (el.classList.contains('removing') && id !== 'finder') {
        el.classList.remove('removing');
        set.set({ dockPinned: list });
        return;
      }
      el.classList.remove('removing');
      const before = list.indexOf(el.dataset.dropBefore ?? '');
      list.splice(before < 0 ? list.length : before, 0, id);
      set.set({ dockPinned: list });
      // Swallow the click that follows a drag.
      el.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  // Drop files from Finder onto the Trash or a folder, or files from Finder or
  // File Explorer onto a Windows app to open them with it.
  const onDragOver = (it: DockItem) => (e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    const ours = types.includes('application/x-yourmac-paths');
    if (ours && (it.kind === 'app' || it.kind === 'folder' || it.kind === 'trash')) {
      e.preventDefault();
      return;
    }
    if ((ours || types.includes('Files')) && openWithTarget(it)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (dropKey !== it.key) setDropKey(it.key);
    }
  };
  const onDragLeave = (it: DockItem) => (e: React.DragEvent) => {
    const to = e.relatedTarget as Node | null;
    if (dropKey === it.key && !(to && (e.currentTarget as HTMLElement).contains(to))) setDropKey(null);
  };
  const onDrop = (it: DockItem) => (e: React.DragEvent) => {
    setDropKey(null);
    const data = e.dataTransfer.getData('application/x-yourmac-paths');
    const target = openWithTarget(it);
    if (target) {
      e.preventDefault();
      // YourMac paths from Finder; from File Explorer, the files' own paths (through the preload).
      const fromFinder = data ? (JSON.parse(data) as string[]) : [];
      const files = [...e.dataTransfer.files];
      const fromExplorer = fromFinder.length ? [] : files.map((f) => native!.fs.pathForFile(f)).filter((p): p is string => !!p);
      const list = fromFinder.length ? fromFinder : fromExplorer;
      const title = `“${target.name}” couldn’t open ${Math.max(list.length, files.length) === 1 ? 'the item' : 'the items'}`;
      if (!list.length) {
        // Only items with a path on this PC can be handed over (not, say, a picture dragged out of a web page).
        if (files.length) notifyFailure(title)(new Error('YourMac can only hand over items that are on this PC.'));
        return;
      }
      void native!.apps.openWith(target.target, list).catch(notifyFailure(title));
      return;
    }
    if (!data) return;
    e.preventDefault();
    const list = JSON.parse(data) as string[];
    if (it.kind === 'trash') list.forEach((p) => void fs.trash(p).catch((err) => sys().notify({ appId: 'finder', title: 'Couldn’t move to Trash', body: String(err.message ?? err) })));
    else if (it.kind === 'folder') list.forEach((p) => void fs.rename(p, paths.join(it.path, paths.basename(p))).catch(() => undefined));
    else if (it.kind === 'app') {
      const p = list[0];
      if (p) sys().launch(it.appId, { path: p });
    }
  };

  return (
    <>
      <div
        ref={wrapRef}
        className={`dock-wrap pos-${position}${hiddenDock ? ' hidden' : ''}`}
        onPointerLeave={onLeave}
        onPointerMove={onMove}
        style={{ '--size': `${size}px` } as React.CSSProperties}
      >
        <div ref={dockRef} className="dock" data-testid="dock">
          <div className="dock-bg" />
          {items.map((it) => {
            const register = (el: HTMLDivElement | null) => {
              if (el) itemRefs.current.set(it.key, el);
              else itemRefs.current.delete(it.key);
              if (it.kind === 'app') registerDockTarget(`app:${it.appId}`, el);
              if (it.kind === 'window') registerDockTarget(`win:${it.windowId}`, el);
            };
            if (it.kind === 'sep') return <div key={it.key} ref={register} className="dock-sep" />;
            const label =
              it.kind === 'app'
                ? appFor(it.appId)!.name
                : it.kind === 'external'
                  ? it.ext.name
                  : it.kind === 'extapp'
                    ? it.app.name
                    : it.kind === 'extwin'
                      ? it.title
                      : it.kind === 'folder'
                        ? it.name
                        : it.kind === 'window'
                          ? (windows[it.windowId]?.title ?? '')
                          : 'Trash';
            const isRunning =
              (it.kind === 'app' && running.includes(it.appId) && !appFor(it.appId)?.overlay) || it.kind === 'extapp' || (it.kind === 'external' && !!it.app);
            // A Windows app bounces from its launch until its first window appears (or 10 s).
            const startingExt = it.kind === 'external' && !it.app && !!launchingExt[it.ext.target];
            const bouncing = (it.kind === 'app' && launching[it.appId]) || startingExt;
            return (
              <div
                key={it.key}
                ref={register}
                className={`dock-item${dragKey === it.key ? ' dragging' : ''}${dropKey === it.key ? ' drop-target' : ''}`}
                data-key={it.key}
                data-kind={it.kind}
                onPointerDown={startDrag(it)}
                onClick={(e) => {
                  if (import.meta.env.DEV && isShellMode) console.info(`[dock] click ${it.key}`);
                  if (it.kind === 'app') clickApp(it.appId);
                  else if (it.kind === 'external' && it.app) void activateApp(it.app, clickMinimizes);
                  else if (it.kind === 'external') {
                    if (!startingExt) launchExternal(it.ext.target, it.ext.name);
                  } else if (it.kind === 'extapp') void activateApp(it.app, clickMinimizes);
                  else if (it.kind === 'extwin') void restoreWindow(it.hwnd, restRectOf(it.key) ?? undefined);
                  else if (it.kind === 'trash') sys().launch('finder', { path: fs.dirs.trash });
                  else if (it.kind === 'window') sys().restore(it.windowId);
                  else if (it.kind === 'folder') {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const p = toScreen(winOf(e.currentTarget), r.left + r.width / 2, r.top);
                    setStack((s) => (s ? null : { path: it.path, x: p.x, y: p.y }));
                  }
                }}
                onContextMenu={onContext(it)}
                onDragOver={onDragOver(it)}
                onDragLeave={onDragLeave(it)}
                onDrop={onDrop(it)}
              >
                <div className="dock-label">{label}</div>
                <div className={`dock-icon${bouncing ? ' bounce' : ''}${startingExt ? ' starting' : ''}`}>
                  {it.kind === 'app' && <AppIcon id={it.appId} size={256} className="dock-svg" />}
                  {it.kind === 'external' && <NativeAppIcon src={it.ext.icon} size={256} app={fromExternal(it.ext)} />}
                  {it.kind === 'extapp' && <NativeAppIcon src={iconOf(it.app)} size={256} app={fromExtApp(it.app)} />}
                  {it.kind === 'extwin' && <ExtMiniWindow icon={iconOf(it.app)} app={fromExtApp(it.app)} title={label} shot={shots.byHwnd[it.hwnd]} />}
                  {it.kind === 'folder' && <AppIcon id="downloads" size={256} className="dock-svg" />}
                  {it.kind === 'trash' && <AppIcon id={trashFull ? 'trash-full' : 'trash'} size={256} className="dock-svg" />}
                  {it.kind === 'window' && <MiniWindow appId={it.appId} title={label} shot={shots.byWindow[it.windowId]} />}
                </div>
                {showIndicators && isRunning && <div className="dock-dot" />}
              </div>
            );
          })}
        </div>
      </div>
      {!isShellMode && <DockStackHost />}
    </>
  );
}

/**
 * A minimized Windows window: a picture of it as it looked when it was
 * minimized, with its app's icon as a badge, like a Mac. Windows minimized
 * outside YourMac have no picture and show their app's icon instead.
 */
function ExtMiniWindow({ icon, app, title, shot }: { icon?: string; app?: IconSubject; title: string; shot?: string }) {
  if (!shot) return <NativeAppIcon src={icon} size={256} app={app} />;
  return (
    <div className="mini-thumb" aria-label={title}>
      <img src={shot} alt="" draggable={false} />
      <div className="mini-badge">
        <NativeAppIcon src={icon} size={22} app={app} />
      </div>
    </div>
  );
}

/** A minimized YourMac window: its picture in shell mode (the helper takes it), else a drawing of a window. */
function MiniWindow({ appId, title, shot }: { appId: string; title: string; shot?: string }) {
  if (shot) {
    return (
      <div className="mini-thumb" aria-label={title}>
        <img src={shot} alt="" draggable={false} />
        <div className="mini-badge">
          <AppIcon id={appId} size={22} />
        </div>
      </div>
    );
  }
  return (
    <div className="mini-window" aria-label={title}>
      <div className="mini-bar">
        <i />
        <i />
        <i />
      </div>
      <div className="mini-body" />
      <div className="mini-badge">
        <AppIcon id={appId} size={22} />
      </div>
    </div>
  );
}

/** Draws the open Downloads stack (classic: in the Dock; shell mode: in the overlay window). */
export function DockStackHost() {
  const stack = useShell((s) => s.dockStack);
  const win = useSurfaceWindow();
  if (!stack) return null;
  const p = fromScreen(win, stack.x, stack.y);
  return <Stack path={stack.path} x={p.x} y={p.y} onClose={() => useShell.getState().set({ dockStack: null })} />;
}

/** Downloads stack: a grid of recent files that opens above the Dock. */
function Stack({ path, x, y, onClose }: { path: string; x: number; y: number; onClose: () => void }) {
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const win = useSurfaceWindow();
  useEffect(() => {
    void fs.list(path).then((l) => setEntries(l.filter((e) => !e.hidden).sort((a, b) => b.mtime - a.mtime).slice(0, 15)));
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.dock-stack, .dock-item')) onClose();
    };
    win.addEventListener('pointerdown', close);
    return () => win.removeEventListener('pointerdown', close);
  }, [path, onClose, win]);
  return (
    <div className="dock-stack" style={{ left: x, top: y - 12 }}>
      <div className="stack-grid">
        {entries.length === 0 && <div className="stack-empty">No items</div>}
        {entries.map((e) => (
          <button
            key={e.path}
            className="stack-item"
            onClick={() => {
              onClose();
              openEntry(e);
            }}
          >
            {e.kind === 'dir' ? <FolderIcon size={56} /> : <FileIcon size={56} ext={paths.extname(e.name)} />}
            <span>{e.name}</span>
          </button>
        ))}
      </div>
      <div className="stack-footer">
        <button
          className="stack-open"
          onClick={() => {
            onClose();
            sys().launch('finder', { path });
          }}
        >
          {isWindowsApp ? 'Open in File Explorer' : 'Open in Finder'}
        </button>
      </div>
    </div>
  );
}
