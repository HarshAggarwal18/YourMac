import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { appFor } from '../apps/registry';
import { AppIcon, FileIcon, FolderIcon, NativeAppIcon } from '../icons/AppIcon';
import { fs, onFsChange, paths, type FsEntry } from '../system/fs';
import { native } from '../system/native';
import { useSettings } from '../system/settings';
import { runningApps, sys, useSystem } from '../system/store';
import type { MenuItem } from '../system/types';
import { openEntry } from './open';
import { registerDockTarget } from './motion';
import './dock.css';

type DockItem =
  | { kind: 'app'; key: string; appId: string; pinned: boolean }
  | { kind: 'external'; key: string; name: string; target: string; icon?: string }
  | { kind: 'sep'; key: string }
  | { kind: 'folder'; key: string; name: string; path: string; symbol: string }
  | { kind: 'window'; key: string; windowId: string; appId: string }
  | { kind: 'trash'; key: string };

const PAD = 4;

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
  const [trashFull, setTrashFull] = useState(false);
  const [stack, setStack] = useState<{ path: string; x: number; y: number } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);

  const running = useMemo(() => runningApps({ order, windows }), [order, windows]);
  const vertical = position !== 'bottom';

  const items: DockItem[] = useMemo(() => {
    const list: DockItem[] = pinned.filter((id) => appFor(id)).map((id) => ({ kind: 'app', key: `app:${id}`, appId: id, pinned: true }));
    const extra = running.filter((id) => !pinned.includes(id) && appFor(id) && !appFor(id)?.hidden);
    if (extra.length && showRecents) {
      list.push({ kind: 'sep', key: 'sep-running' });
      for (const id of extra) list.push({ kind: 'app', key: `app:${id}`, appId: id, pinned: false });
    }
    for (const ext of externalApps.filter((a) => pinned.includes(`ext:${a.target}`))) {
      list.push({ kind: 'external', key: `ext:${ext.target}`, name: ext.name, target: ext.target, icon: ext.icon });
    }
    list.push({ kind: 'sep', key: 'sep-end' });
    list.push({ kind: 'folder', key: 'downloads', name: 'Downloads', path: fs.dirs.downloads, symbol: 'downloads' });
    if (!toIcon) {
      const minimized = Object.values(windows)
        .filter((w) => w.phase === 'minimized' || w.phase === 'minimizing' || (w.phase === 'restoring' && w.minimizedAt))
        .sort((a, b) => (a.minimizedAt ?? 0) - (b.minimizedAt ?? 0));
      for (const w of minimized) list.push({ kind: 'window', key: `win:${w.id}`, windowId: w.id, appId: w.appId });
    }
    list.push({ kind: 'trash', key: 'trash' });
    return list;
  }, [pinned, running, showRecents, windows, toIcon, externalApps]);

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
        position === 'bottom' ? e.clientY >= window.innerHeight - 3 : position === 'left' ? e.clientX <= 3 : e.clientX >= window.innerWidth - 3;
      if (edge) setRevealed(true);
    };
    window.addEventListener('pointermove', onMoveDoc);
    return () => window.removeEventListener('pointermove', onMoveDoc);
  }, [autohide, fullscreenActive, position]);

  const hiddenDock = ((autohide || !!fullscreenActive) && !revealed && !stack) || overlay === 'launchpad';

  // ---------- actions ----------
  const clickApp = (appId: string) => sys().activate(appId);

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
        { label: 'Show in Finder', action: () => s.launch('finder', { path: '/Applications' }) },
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
    else if (it.kind === 'external')
      menu = [
        { label: 'Open', action: () => void native?.apps.launch(it.target) },
        {
          label: 'Remove from Dock',
          action: () => useSettings.getState().set({ dockPinned: useSettings.getState().dockPinned.filter((p) => p !== it.key) }),
        },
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
    s.openContextMenu(x, Math.max(30, y), menu);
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
      el.dataset.dropIndex = String(idx);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      if (!started) return;
      ev.stopPropagation();
      el.style.transform = '';
      setDragKey(null);
      const set = useSettings.getState();
      const list = set.dockPinned.filter((p) => p !== id);
      if (el.classList.contains('removing') && id !== 'finder') {
        el.classList.remove('removing');
        set.set({ dockPinned: list });
        return;
      }
      el.classList.remove('removing');
      const idx = Number(el.dataset.dropIndex ?? list.length);
      list.splice(idx, 0, id);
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
                  : it.kind === 'folder'
                    ? it.name
                    : it.kind === 'window'
                      ? (windows[it.windowId]?.title ?? '')
                      : 'Trash';
            const isRunning = it.kind === 'app' && running.includes(it.appId) && !appFor(it.appId)?.overlay;
            const bouncing = it.kind === 'app' && launching[it.appId];
            return (
              <div
                key={it.key}
                ref={register}
                className={`dock-item${dragKey === it.key ? ' dragging' : ''}`}
                data-key={it.key}
                onPointerDown={startDrag(it)}
                onClick={(e) => {
                  if (it.kind === 'app') clickApp(it.appId);
                  else if (it.kind === 'external') void native?.apps.launch(it.target);
                  else if (it.kind === 'trash') sys().launch('finder', { path: fs.dirs.trash });
                  else if (it.kind === 'window') sys().restore(it.windowId);
                  else if (it.kind === 'folder') {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setStack((s) => (s ? null : { path: it.path, x: r.left + r.width / 2, y: r.top }));
                  }
                }}
                onContextMenu={onContext(it)}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-yourmac-paths') && it.kind !== 'external') e.preventDefault();
                }}
                onDrop={onDrop(it)}
              >
                <div className="dock-label">{label}</div>
                <div className={`dock-icon${bouncing ? ' bounce' : ''}`}>
                  {it.kind === 'app' && <AppIcon id={it.appId} size={256} className="dock-svg" />}
                  {it.kind === 'external' && <NativeAppIcon src={it.icon} size={256} />}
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
      {stack && <Stack path={stack.path} x={stack.x} y={stack.y} onClose={() => setStack(null)} />}
    </>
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

/** Downloads stack: a grid of recent files that opens above the Dock. */
function Stack({ path, x, y, onClose }: { path: string; x: number; y: number; onClose: () => void }) {
  const [entries, setEntries] = useState<FsEntry[]>([]);
  useEffect(() => {
    void fs.list(path).then((l) => setEntries(l.filter((e) => !e.hidden).sort((a, b) => b.mtime - a.mtime).slice(0, 15)));
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.dock-stack, .dock-item')) onClose();
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [path, onClose]);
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
          Open in Finder
        </button>
      </div>
    </div>
  );
}
