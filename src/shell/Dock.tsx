import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isInternalAppShown } from '../apps/availability';
import { appFor } from '../apps/registry';
import { AppIcon, FileIcon, FolderIcon, NativeAppIcon } from '../icons/AppIcon';
import { fs, onFsChange, paths, type FsEntry } from '../system/fs';
import { isShellMode, isWindowsApp, native } from '../system/native';
import { useRealApps } from '../system/realApps';
import { useSettings } from '../system/settings';
import { runningApps, sys, useSystem } from '../system/store';
import { fromScreen, toScreen, useSurfaceWindow, winOf } from '../system/surface';
import type { MenuItem } from '../system/types';
import { openEntry } from './open';
import { registerDockTarget } from './motion';
import { activateApp, closeWindow, focusWindow, hideApp, iconOf, quitApp, useExternal, useExternalApps, type ExtApp } from './native/external';
import { useShell } from './shellState';
import './dock.css';

type DockItem =
  | { kind: 'app'; key: string; appId: string; pinned: boolean }
  | { kind: 'external'; key: string; name: string; target: string; icon?: string; app?: ExtApp }
  | { kind: 'extapp'; key: string; app: ExtApp }
  | { kind: 'extwin'; key: string; hwnd: number; app: ExtApp; title: string }
  | { kind: 'sep'; key: string }
  | { kind: 'folder'; key: string; name: string; path: string; symbol: string }
  | { kind: 'window'; key: string; windowId: string; appId: string }
  | { kind: 'trash'; key: string };

const PAD = 4;

/** Starts a Windows app from its Dock icon; a failure (uninstalled since) becomes a notification. */
function launchExternal(target: string, name: string) {
  native?.apps.launch(target).catch((err: Error) => sys().notify({ appId: 'finder', title: `“${name}” couldn’t be opened`, body: err.message }));
}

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
  useExternal((s) => s.icons);
  const clickMinimizes = useSettings((s) => s.dockClickMinimizes);
  const [trashFull, setTrashFull] = useState(false);
  const stack = useShell((s) => s.dockStack);
  const setStack = (fn: (s: { path: string; x: number; y: number } | null) => { path: string; x: number; y: number } | null) =>
    useShell.getState().set({ dockStack: fn(useShell.getState().dockStack) });
  const win = useSurfaceWindow();
  const [revealed, setRevealed] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);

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
        list.push({ kind: 'external', key: p, name: ext.name, target: ext.target, icon: ext.icon, app });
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
    if (others.length) {
      if (!list.some((i) => i.key === 'sep-running')) list.push({ kind: 'sep', key: 'sep-running' });
      for (const app of others) list.push({ kind: 'extapp', key: `ext-run:${app.key}`, app });
    }
    list.push({ kind: 'sep', key: 'sep-end' });
    list.push({ kind: 'folder', key: 'downloads', name: 'Downloads', path: fs.dirs.downloads, symbol: 'downloads' });
    if (!toIcon) {
      const minimized = Object.values(windows)
        .filter((w) => w.phase === 'minimized' || w.phase === 'minimizing' || (w.phase === 'restoring' && w.minimizedAt))
        .sort((a, b) => (a.minimizedAt ?? 0) - (b.minimizedAt ?? 0));
      for (const w of minimized) list.push({ kind: 'window', key: `win:${w.id}`, windowId: w.id, appId: w.appId });
      for (const app of running3p) {
        for (const w of app.windows) if (w.minimized) list.push({ kind: 'extwin', key: `extwin:${w.hwnd}`, hwnd: w.hwnd, app, title: w.title || app.name });
      }
    }
    list.push({ kind: 'trash', key: 'trash' });
    return list;
    // realAppsLoaded and defaultBrowser change what isInternalAppShown answers.
  }, [pinned, running, showRecents, windows, toIcon, externalApps, running3p, realAppsLoaded, defaultBrowser]);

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
      const w = it.kind === 'sep' ? 13 : size;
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

  const externalMenu = (app: ExtApp, pinnedKey?: string): MenuItem[] => {
    const items: MenuItem[] = app.windows.map((w) => ({
      label: w.title || app.name,
      checked: w.hwnd === front3p,
      action: () => void activateApp({ ...app, windows: [w] }, false),
    }));
    if (items.length) items.push({ separator: true });
    const shortcut = app.shortcut;
    const key = pinnedKey ?? (shortcut ? `ext:${shortcut.target}` : undefined);
    items.push({
      label: 'Options',
      submenu: [
        {
          label: 'Keep in Dock',
          checked: !!pinnedKey,
          disabled: !key,
          action: () => {
            if (!key) return;
            const set = useSettings.getState();
            set.set({ dockPinned: pinnedKey ? set.dockPinned.filter((p) => p !== key) : [...set.dockPinned, key] });
          },
        },
      ],
    });
    items.push(
      { separator: true },
      { label: 'Hide', action: () => void hideApp(app) },
      { label: 'Quit', action: () => void quitApp(app) },
    );
    return items;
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
      ],
    });
    if (isRunning) {
      items.push({ separator: true });
      items.push({ label: 'Show All Windows', action: () => s.setOverlay('expose') });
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
    else if (it.kind === 'external' && it.app) menu = externalMenu(it.app, it.key);
    else if (it.kind === 'external')
      menu = [
        { label: 'Open', action: () => launchExternal(it.target, it.name) },
        {
          label: 'Remove from Dock',
          action: () => useSettings.getState().set({ dockPinned: useSettings.getState().dockPinned.filter((p) => p !== it.key) }),
        },
      ];
    else if (it.kind === 'extapp') menu = externalMenu(it.app);
    else if (it.kind === 'extwin')
      menu = [
        { label: 'Restore', action: () => void focusWindow(it.hwnd) },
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
    if (e.button !== 0 || (it.kind !== 'app' && it.kind !== 'external') || (it.kind === 'app' && !it.pinned)) return;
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

  // Drop files from Finder onto the Trash or a folder.
  const onDrop = (it: DockItem) => (e: React.DragEvent) => {
    const data = e.dataTransfer.getData('application/x-yourmac-paths');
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
                  ? it.name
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
            const bouncing = it.kind === 'app' && launching[it.appId];
            return (
              <div
                key={it.key}
                ref={register}
                className={`dock-item${dragKey === it.key ? ' dragging' : ''}`}
                data-key={it.key}
                onPointerDown={startDrag(it)}
                onClick={(e) => {
                  if (import.meta.env.DEV && isShellMode) console.info(`[dock] click ${it.key}`);
                  if (it.kind === 'app') clickApp(it.appId);
                  else if (it.kind === 'external' && it.app) void activateApp(it.app, clickMinimizes);
                  else if (it.kind === 'external') launchExternal(it.target, it.name);
                  else if (it.kind === 'extapp') void activateApp(it.app, clickMinimizes);
                  else if (it.kind === 'extwin') void focusWindow(it.hwnd);
                  else if (it.kind === 'trash') sys().launch('finder', { path: fs.dirs.trash });
                  else if (it.kind === 'window') sys().restore(it.windowId);
                  else if (it.kind === 'folder') {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const p = toScreen(winOf(e.currentTarget), r.left + r.width / 2, r.top);
                    setStack((s) => (s ? null : { path: it.path, x: p.x, y: p.y }));
                  }
                }}
                onContextMenu={onContext(it)}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-yourmac-paths') && (it.kind === 'app' || it.kind === 'folder' || it.kind === 'trash')) e.preventDefault();
                }}
                onDrop={onDrop(it)}
              >
                <div className="dock-label">{label}</div>
                <div className={`dock-icon${bouncing ? ' bounce' : ''}`}>
                  {it.kind === 'app' && <AppIcon id={it.appId} size={256} className="dock-svg" />}
                  {it.kind === 'external' && <NativeAppIcon src={it.icon} size={256} />}
                  {it.kind === 'extapp' && <NativeAppIcon src={iconOf(it.app)} size={256} />}
                  {it.kind === 'extwin' && <ExtMiniWindow icon={iconOf(it.app)} title={label} />}
                  {it.kind === 'folder' && <AppIcon id="downloads" size={256} className="dock-svg" />}
                  {it.kind === 'trash' && <AppIcon id={trashFull ? 'trash-full' : 'trash'} size={256} className="dock-svg" />}
                  {it.kind === 'window' && <MiniWindow appId={it.appId} title={label} />}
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

function ExtMiniWindow({ icon, title }: { icon?: string; title: string }) {
  return (
    <div className="mini-window" title={title}>
      <div className="mini-bar">
        <i />
        <i />
        <i />
      </div>
      <div className="mini-body" />
      <div className="mini-badge">
        <NativeAppIcon src={icon} size={22} />
      </div>
    </div>
  );
}

function MiniWindow({ appId, title }: { appId: string; title: string }) {
  return (
    <div className="mini-window" title={title}>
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
