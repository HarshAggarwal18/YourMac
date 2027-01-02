import { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon, FileIcon, FolderIcon, NativeAppIcon } from '../icons/AppIcon';
import { iconMenuItems } from '../icons/custom/actions';
import { fromEntry } from '../icons/custom/subject';
import { fs, IMAGE_EXT, onFsChange, paths, type FsEntry } from '../system/fs';
import { useSettings } from '../system/settings';
import { isEditable, matches } from '../system/shortcuts';
import { sys, useSystem } from '../system/store';
import { docOf, eventPoint, useSurfaceWindow } from '../system/surface';
import type { MenuItem } from '../system/types';
import { canAccept, dropInto } from './dnd';
import { folderSymbol, newFolderIn, openEntry } from './open';
import { useScreen } from './useScreen';
import { WALLPAPERS } from '../system/wallpapers';
import './desktop.css';

const CELL_W = 96;
const CELL_H = 100;

export function entryIcon(e: FsEntry, size: number) {
  if (e.app) return <AppIcon id={e.app} size={size} />;
  if (e.external) return <NativeAppIcon src={e.icon} size={size} app={fromEntry(e, useSystem.getState().externalApps)} />;
  if (e.kind === 'dir') return <FolderIcon size={size} symbol={folderSymbol(e.path)} />;
  return <FileIcon size={size} ext={paths.extname(e.name)} />;
}

function Thumb({ entry, size }: { entry: FsEntry; size: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!IMAGE_EXT.includes(paths.extname(entry.name))) return;
    let alive = true;
    void fs.url(entry.path).then((u) => alive && setSrc(u)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [entry.path, entry.mtime, entry.name]);
  if (!src) return entryIcon(entry, size);
  return (
    <div className="thumb" style={{ width: size, height: size }}>
      <img src={src} alt="" draggable={false} />
    </div>
  );
}
export { Thumb as EntryThumb };

export function DesktopIcons() {
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const positions = useSettings((s) => s.desktopIcons);
  const tags = useSettings((s) => s.tags);
  const scr = useScreen();
  const focusedNull = useSystem((s) => s.focusedId === null);
  const overlay = useSystem((s) => s.overlay);
  const rootRef = useRef<HTMLDivElement>(null);
  const win = useSurfaceWindow();

  const reload = useCallback(() => {
    void fs
      .list(fs.dirs.desktop)
      .then((l) => setEntries(l.filter((e) => !e.hidden).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setEntries([]));
  }, []);

  useEffect(() => {
    void fs.ready().then(reload);
    return onFsChange((dirs) => {
      if (dirs.has(fs.dirs.desktop)) reload();
    });
  }, [reload]);

  // Auto-arranged slots run down from the top-right corner, like a Mac.
  const rows = Math.max(1, Math.floor((scr.h - 40 - 90) / CELL_H));
  const autoPos = (i: number) => ({
    x: scr.w - CELL_W - 12 - Math.floor(i / rows) * CELL_W,
    y: 34 + (i % rows) * CELL_H,
  });
  let auto = 0;
  const layout = entries.map((e) => {
    const p = positions[e.path];
    if (p) return { e, x: Math.min(p.x, scr.w - CELL_W), y: Math.min(p.y, scr.h - CELL_H - 20) };
    return { e, ...autoPos(auto++) };
  });

  const selectedEntries = () => entries.filter((e) => selected.has(e.path));

  const trashSelected = () => {
    for (const e of selectedEntries()) {
      void fs.trash(e.path).catch((err) => sys().notify({ appId: 'finder', title: 'Couldn’t move to Trash', body: String(err.message ?? err) }));
    }
    setSelected(new Set());
  };

  // Keyboard shortcuts while the desktop (Finder) is focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!focusedNull || overlay || isEditable(e.target) || renaming) return;
      const sel = selectedEntries();
      if (e.key === 'Enter' && sel.length === 1) {
        e.preventDefault();
        setRenaming(sel[0].path);
      } else if ((matches(e, '⌘O') || matches(e, '⌘↓')) && sel.length) {
        e.preventDefault();
        sel.forEach((s) => openEntry(s));
      } else if (matches(e, '⌘⌫') || e.key === 'Delete') {
        if (sel.length) {
          e.preventDefault();
          trashSelected();
        }
      } else if (e.key === ' ' && sel.length) {
        e.preventDefault();
        sys().setQuickLook({ paths: sel.map((s) => s.path), index: 0 });
      } else if (matches(e, '⌘A')) {
        e.preventDefault();
        setSelected(new Set(entries.map((x) => x.path)));
      } else if (matches(e, '⇧⌘N')) {
        e.preventDefault();
        void newFolderIn(fs.dirs.desktop).then((p) => {
          setSelected(new Set([p]));
          setRenaming(p);
        });
      }
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  });

  const desktopMenu = (): MenuItem[] => {
    const set = useSettings.getState();
    return [
      {
        label: 'New Folder',
        shortcut: '⇧⌘N',
        action: () =>
          void newFolderIn(fs.dirs.desktop).then((p) => {
            setSelected(new Set([p]));
            setRenaming(p);
          }),
      },
      { separator: true },
      { label: 'Get Info', shortcut: '⌘I', disabled: true },
      {
        label: 'Change Wallpaper…',
        action: () => sys().launch('settings', { pane: 'wallpaper' }),
      },
      {
        label: 'Next Wallpaper',
        action: () => {
          const i = WALLPAPERS.findIndex((w) => w.id === set.wallpaper);
          set.set({ wallpaper: WALLPAPERS[(i + 1) % WALLPAPERS.length].id });
        },
      },
      { separator: true },
      { label: 'Clean Up', action: () => set.set({ desktopIcons: {} }) },
      {
        label: 'Sort By',
        submenu: [
          { label: 'Name', action: () => set.set({ desktopIcons: {} }) },
          {
            label: 'Date Modified',
            action: () => {
              const sorted = [...entries].sort((a, b) => b.mtime - a.mtime);
              const pos: Record<string, { x: number; y: number }> = {};
              sorted.forEach((e, i) => (pos[e.path] = autoPos(i)));
              set.set({ desktopIcons: pos });
            },
          },
        ],
      },
      { separator: true },
      { label: 'Open Desktop in Finder', action: () => sys().openWindow('finder', { path: fs.dirs.desktop }) },
    ];
  };

  const iconMenu = (e: FsEntry): MenuItem[] => {
    const many = selected.size > 1 && selected.has(e.path);
    return [
      { label: 'Open', action: () => (many ? selectedEntries() : [e]).forEach((x) => openEntry(x)) },
      { separator: true },
      { label: 'Move to Trash', action: () => (many ? trashSelected() : void fs.trash(e.path)) },
      { separator: true },
      { label: 'Rename', disabled: many, action: () => setRenaming(e.path) },
      {
        label: 'Duplicate',
        action: async () => {
          const names = entries.map((x) => x.name);
          const dup = paths.uniqueName(`${paths.stem(e.name)} copy${e.name.includes('.') ? '.' + paths.extname(e.name) : ''}`, names);
          await fs.copy(e.path, paths.join(fs.dirs.desktop, dup)).catch(() => undefined);
        },
      },
      { label: 'Quick Look', action: () => sys().setQuickLook({ paths: [e.path], index: 0 }) },
      { separator: true },
      { label: 'Show in Finder', action: () => sys().openWindow('finder', { path: fs.dirs.desktop, select: e.path }) },
      // Apps and shortcuts to apps: Get Info, Change Icon… (src/icons/custom).
      ...(() => {
        const items = many ? [] : iconMenuItems(fromEntry(e, useSystem.getState().externalApps));
        return items.length ? [{ separator: true as const }, ...items] : [];
      })(),
    ];
  };

  // ---------- pointer handling ----------
  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== rootRef.current) return;
    sys().focus(null);
    sys().closeContextMenu();
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey) setSelected(new Set());
    const x0 = e.clientX;
    const y0 = e.clientY;
    const base = new Set(e.shiftKey || e.ctrlKey || e.metaKey ? selected : []);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const b = { x0, y0, x1: ev.clientX, y1: ev.clientY };
      setBand(b);
      const minX = Math.min(b.x0, b.x1);
      const maxX = Math.max(b.x0, b.x1);
      const minY = Math.min(b.y0, b.y1);
      const maxY = Math.max(b.y0, b.y1);
      const next = new Set(base);
      for (const l of layout) {
        const hit = l.x + 18 < maxX && l.x + CELL_W - 18 > minX && l.y + 4 < maxY && l.y + 80 > minY;
        if (hit) next.add(l.e.path);
      }
      setSelected(next);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      setBand(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const onIconDown = (entry: FsEntry, x: number, y: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    sys().focus(null);
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    let sel = selected;
    if (additive) {
      sel = new Set(selected);
      if (sel.has(entry.path)) sel.delete(entry.path);
      else sel.add(entry.path);
    } else if (!selected.has(entry.path)) sel = new Set([entry.path]);
    setSelected(sel);
    const el = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    const group = layout.filter((l) => sel.has(l.e.path));
    const nodes = group.map((g) => rootRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(g.e.path)}"]`));
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      nodes.forEach((n) => n && (n.style.transform = `translate(${dx}px, ${dy}px)`));
      const over = docOf(el).elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.dropDir && !sel.has((n as HTMLElement).dataset.path!));
      rootRef.current?.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
      over?.classList.add('drop-target');
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      nodes.forEach((n) => n && (n.style.transform = ''));
      rootRef.current?.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
      if (!moved) return;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      const targets = docOf(el).elementsFromPoint(ev.clientX, ev.clientY) as HTMLElement[];
      const folder = targets.find((n) => n.dataset?.dropDir && !sel.has(n.dataset.path!));
      const dockTrash = targets.find((n) => n.dataset?.key === 'trash');
      const finderDir = targets.find((n) => n.dataset?.finderDir)?.dataset.finderDir;
      if (dockTrash) {
        group.forEach((g) => void fs.trash(g.e.path).catch(() => undefined));
        return;
      }
      const into = folder?.dataset.dropDir ?? (finderDir && finderDir !== fs.dirs.desktop ? finderDir : undefined);
      if (into) {
        group.forEach((g) => void fs.rename(g.e.path, paths.join(into, g.e.name)).catch((err) => sys().notify({ appId: 'finder', title: 'Couldn’t move item', body: String(err.message ?? err) })));
        return;
      }
      const pos = { ...useSettings.getState().desktopIcons };
      group.forEach((g) => {
        pos[g.e.path] = {
          x: Math.max(0, Math.min(scr.w - CELL_W, g.x + dx)),
          y: Math.max(28, Math.min(scr.h - CELL_H, g.y + dy)),
        };
      });
      useSettings.getState().set({ desktopIcons: pos });
      void x;
      void y;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const commitRename = async (entry: FsEntry, name: string) => {
    setRenaming(null);
    const n = name.trim();
    if (!n || n === entry.name) return;
    const err = paths.validName(n);
    if (err) {
      sys().showAlert({ appId: 'finder', title: `The name “${n}” can’t be used.`, message: err, buttons: [{ label: 'OK', primary: true }] });
      return;
    }
    const to = paths.join(fs.dirs.desktop, n);
    try {
      await fs.rename(entry.path, to);
      const pos = { ...useSettings.getState().desktopIcons };
      if (pos[entry.path]) {
        pos[to] = pos[entry.path];
        delete pos[entry.path];
        useSettings.getState().set({ desktopIcons: pos });
      }
      setSelected(new Set([to]));
    } catch (err) {
      sys().showAlert({ appId: 'finder', title: 'The item couldn’t be renamed.', message: String((err as Error).message), buttons: [{ label: 'OK', primary: true }] });
    }
  };

  return (
    <div
      ref={rootRef}
      className="desktop-icons"
      data-finder-dir={fs.dirs.desktop}
      onPointerDown={onBackgroundDown}
      onDragOver={(e) => {
        if (!canAccept(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = e.altKey || e.ctrlKey ? 'copy' : 'move';
      }}
      onDrop={(e) => {
        if (!canAccept(e)) return;
        e.preventDefault();
        const at = { x: e.clientX - CELL_W / 2, y: e.clientY - 36 };
        void dropInto(fs.dirs.desktop, e, e.altKey || e.ctrlKey).then((made) => {
          if (!made.length) return;
          const pos = { ...useSettings.getState().desktopIcons };
          made.forEach((p, i) => (pos[p] = { x: Math.max(0, Math.min(scr.w - CELL_W, at.x + i * 12)), y: Math.max(28, Math.min(scr.h - CELL_H, at.y + i * 12)) }));
          useSettings.getState().set({ desktopIcons: pos });
          setSelected(new Set(made));
        });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === rootRef.current) {
          sys().focus(null);
          const p = eventPoint(e.nativeEvent);
          sys().openContextMenu(p.x, p.y, desktopMenu());
        }
      }}
    >
      {layout.map(({ e, x, y }) => {
        const tagColor = tags[e.path]?.[0];
        return (
          <div
            key={e.path}
            className={`desktop-icon${selected.has(e.path) ? ' selected' : ''}`}
            style={{ left: x, top: y }}
            data-path={e.path}
            data-drop-dir={e.kind === 'dir' ? e.path : undefined}
            onPointerDown={onIconDown(e, x, y)}
            onDragOver={(ev) => {
              if (e.kind !== 'dir' || !canAccept(ev)) return;
              ev.preventDefault();
              ev.stopPropagation();
              ev.currentTarget.classList.add('drop-target');
            }}
            onDragLeave={(ev) => ev.currentTarget.classList.remove('drop-target')}
            onDrop={(ev) => {
              if (e.kind !== 'dir' || !canAccept(ev)) return;
              ev.preventDefault();
              ev.stopPropagation();
              ev.currentTarget.classList.remove('drop-target');
              void dropInto(e.path, ev, ev.altKey || ev.ctrlKey);
            }}
            onDoubleClick={() => openEntry(e)}
            onContextMenu={(ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              if (!selected.has(e.path)) setSelected(new Set([e.path]));
              const p = eventPoint(ev.nativeEvent);
              sys().openContextMenu(p.x, p.y, iconMenu(e));
            }}
          >
            <div className="desktop-icon-img">
              <Thumb entry={e} size={64} />
            </div>
            {renaming === e.path ? (
              <RenameField initial={e.name} onDone={(n) => void commitRename(e, n)} onCancel={() => setRenaming(null)} />
            ) : (
              <div className="desktop-icon-label">
                {tagColor && <span className="tag-dot" style={{ background: tagColor }} />}
                {e.name}
              </div>
            )}
          </div>
        );
      })}
      {band && (
        <div
          className="select-band"
          style={{
            left: Math.min(band.x0, band.x1),
            top: Math.min(band.y0, band.y1),
            width: Math.abs(band.x1 - band.x0),
            height: Math.abs(band.y1 - band.y0),
          }}
        />
      )}
    </div>
  );
}

export function RenameField({ initial, onDone, onCancel }: { initial: string; onDone: (v: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  return (
    <textarea
      ref={ref}
      className="rename-field"
      defaultValue={initial}
      rows={1}
      spellCheck={false}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          onDone(e.currentTarget.value);
        } else if (e.key === 'Escape') onCancel();
      }}
      onBlur={(e) => onDone(e.currentTarget.value)}
    />
  );
}
