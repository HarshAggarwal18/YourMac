import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setDragPaths } from '../../shell/dnd';
import { EntryThumb, RenameField, entryIcon } from '../../shell/DesktopIcons';
import { fs, IMAGE_EXT, TEXT_EXT, VIDEO_EXT, formatSize, kindOf, paths, type FsEntry } from '../../system/fs';
import { sys } from '../../system/store';
import { eventPoint, winOf } from '../../system/surface';
import type { MenuItem } from '../../system/types';
import type { SortKey } from './prefs';
import { useDir } from './useDir';

export interface ViewProps {
  path: string;
  entries: FsEntry[];
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  renaming: string | null;
  commitRename: (e: FsEntry, name: string) => void;
  cancelRename: () => void;
  open: (e: FsEntry) => void;
  navigate: (p: string) => void;
  itemMenu: (e: FsEntry) => MenuItem[];
  dropHandlers: (dir: string) => Record<string, (e: React.DragEvent) => void>;
  dropTarget: string | null;
  iconSize: number;
  sortKey: SortKey;
  sortDir: 1 | -1;
  sortBy: (k: SortKey) => void;
  searching: boolean;
  showHidden: boolean;
}

export function formatDate(ms: number): string {
  if (!ms) return '--';
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = (day(now) - day(d)) / 86400000;
  if (diff === 0) return `Today at ${time}`;
  if (diff === 1) return `Yesterday at ${time}`;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} at ${time}`;
}

/** Click, ⌘-click and ⇧-click selection with a remembered anchor. */
function useSelection({ entries, selected, setSelected }: ViewProps) {
  const anchor = useRef<string | null>(null);
  const click = (e: FsEntry, ev: React.MouseEvent | React.PointerEvent) => {
    const toggle = ev.metaKey || ev.ctrlKey;
    if (ev.shiftKey && anchor.current) {
      const a = entries.findIndex((x) => x.path === anchor.current);
      const b = entries.findIndex((x) => x.path === e.path);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelected(new Set(entries.slice(lo, hi + 1).map((x) => x.path)));
        return;
      }
    }
    anchor.current = e.path;
    if (toggle) {
      const next = new Set(selected);
      if (next.has(e.path)) next.delete(e.path);
      else next.add(e.path);
      setSelected(next);
    } else if (!selected.has(e.path) || selected.size > 1) {
      setSelected(new Set([e.path]));
    }
  };
  return { click, anchor };
}

/** Rubber-band selection inside a scrolling container. */
function useBand(root: React.RefObject<HTMLDivElement | null>, v: ViewProps) {
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const onPointerDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0 || (ev.target as HTMLElement).closest('[data-path], th, input, textarea')) return;
    const el = root.current;
    if (!el) return;
    el.focus();
    const additive = ev.metaKey || ev.ctrlKey || ev.shiftKey;
    const base = new Set(additive ? v.selected : []);
    if (!additive) v.setSelected(new Set());
    const box = el.getBoundingClientRect();
    const toLocal = (x: number, y: number) => ({ x: x - box.left + el.scrollLeft, y: y - box.top + el.scrollTop });
    const start = toLocal(ev.clientX, ev.clientY);
    const items = Array.from(el.querySelectorAll<HTMLElement>('[data-path]')).map((n) => {
      const r = (n.querySelector('.fi-hit') ?? n).getBoundingClientRect();
      const p = toLocal(r.left, r.top);
      return { path: n.dataset.path!, x: p.x, y: p.y, w: r.width, h: r.height };
    });
    el.setPointerCapture(ev.pointerId);
    let moved = false;
    const move = (e: PointerEvent) => {
      const cur = toLocal(e.clientX, e.clientY);
      const b = { x: Math.min(start.x, cur.x), y: Math.min(start.y, cur.y), w: Math.abs(cur.x - start.x), h: Math.abs(cur.y - start.y) };
      if (!moved && b.w + b.h < 4) return;
      moved = true;
      setBand(b);
      const next = new Set(base);
      for (const it of items) if (it.x < b.x + b.w && it.x + it.w > b.x && it.y < b.y + b.h && it.y + it.h > b.y) next.add(it.path);
      v.setSelected(next);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      setBand(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  const node = band ? <div className="finder-band" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} /> : null;
  return { onPointerDown, node };
}

/** Props shared by every item: selection, drag, drop, open and context menu. */
function itemProps(v: ViewProps, e: FsEntry, click: (e: FsEntry, ev: React.MouseEvent) => void) {
  const isDir = e.kind === 'dir' && !e.app;
  return {
    'data-path': e.path,
    'data-drop-dir': isDir ? e.path : undefined,
    draggable: v.renaming !== e.path,
    onPointerDown: (ev: React.PointerEvent) => {
      if (ev.button === 0) click(e, ev);
    },
    onDoubleClick: () => v.open(e),
    onContextMenu: (ev: React.MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const p = eventPoint(ev.nativeEvent);
      sys().openContextMenu(p.x, p.y, v.itemMenu(e));
    },
    onDragStart: (ev: React.DragEvent) => {
      const list = v.selected.has(e.path) ? [...v.selected] : [e.path];
      if (!v.selected.has(e.path)) v.setSelected(new Set([e.path]));
      setDragPaths(ev, list);
    },
    ...(isDir ? v.dropHandlers(e.path) : {}),
  };
}

function scrollSelectedIntoView(root: HTMLElement | null) {
  root?.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Arrow-key movement through a flat list, with ⌘↓ to open. */
function useArrowKeys(v: ViewProps, root: React.RefObject<HTMLDivElement | null>, cols: () => number, anchor: React.RefObject<string | null>) {
  return (ev: React.KeyboardEvent) => {
    if (v.renaming) return;
    const mod = ev.metaKey || ev.ctrlKey;
    const list = v.entries;
    if (mod && ev.key === 'ArrowDown') {
      ev.preventDefault();
      list.filter((x) => v.selected.has(x.path)).forEach(v.open);
      return;
    }
    const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowDown' ? cols() : ev.key === 'ArrowUp' ? -cols() : 0;
    if (!step || mod) return;
    ev.preventDefault();
    if (!list.length) return;
    const cur = list.findIndex((x) => x.path === (anchor.current && v.selected.has(anchor.current) ? anchor.current : [...v.selected].pop()));
    const next = cur < 0 ? 0 : Math.max(0, Math.min(list.length - 1, cur + step));
    anchor.current = list[next].path;
    if (ev.shiftKey) v.setSelected(new Set([...v.selected, list[next].path]));
    else v.setSelected(new Set([list[next].path]));
    winOf(ev.currentTarget).requestAnimationFrame(() => scrollSelectedIntoView(root.current));
  };
}

// ---------------------------------------------------------------- icons

export function IconView(v: ViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const { click, anchor } = useSelection(v);
  const band = useBand(root, v);
  const cell = Math.max(90, v.iconSize + 40);
  const cols = () => Math.max(1, Math.floor(((root.current?.clientWidth ?? 600) - 24) / cell));
  const onKey = useArrowKeys(v, root, cols, anchor);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    scrollSelectedIntoView(root.current);
  }, [v.path]);
  return (
    <div ref={root} className="finder-icons" tabIndex={0} onKeyDown={onKey} onPointerDown={band.onPointerDown} style={{ gridTemplateColumns: `repeat(auto-fill, ${cell}px)` }}>
      {v.entries.map((e) => (
        <div
          key={e.path}
          className={`fi-item${v.selected.has(e.path) ? ' selected' : ''}${v.dropTarget === e.path ? ' drop' : ''}${e.path.includes('/.') ? ' hidden-file' : ''}`}
          {...itemProps(v, e, click)}
        >
          <div className="fi-icon fi-hit" style={{ width: v.iconSize + 8, height: v.iconSize + 8 }}>
            <EntryThumb entry={e} size={v.iconSize} />
          </div>
          {v.renaming === e.path ? (
            <RenameField initial={e.name} onDone={(n) => v.commitRename(e, n)} onCancel={v.cancelRename} />
          ) : (
            <div className="fi-name">
              <span className="fi-hit">{e.name}</span>
            </div>
          )}
        </div>
      ))}
      {band.node}
    </div>
  );
}

// ---------------------------------------------------------------- list

const COLUMNS: { key: SortKey; label: string; cls: string }[] = [
  { key: 'name', label: 'Name', cls: 'c-name' },
  { key: 'mtime', label: 'Date Modified', cls: 'c-date' },
  { key: 'size', label: 'Size', cls: 'c-size' },
  { key: 'kind', label: 'Kind', cls: 'c-kind' },
];

export function ListView(v: ViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const { click, anchor } = useSelection(v);
  const band = useBand(root, v);
  const onKey = useArrowKeys(v, root, () => 1, anchor);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    scrollSelectedIntoView(root.current);
  }, [v.path]);
  return (
    <div ref={root} className="finder-list" tabIndex={0} onKeyDown={onKey} onPointerDown={band.onPointerDown}>
      <table className="table">
        <colgroup>
          <col style={{ width: '46%' }} />
          <col style={{ width: '24%' }} />
          <col style={{ width: '10%' }} />
          <col style={{ width: '20%' }} />
        </colgroup>
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.key} className={`${c.cls}${v.sortKey === c.key ? ' sorted' : ''}`} onClick={() => v.sortBy(c.key)}>
                {c.label}
                {v.sortKey === c.key && (v.sortDir === 1 ? <ChevronUp size={11} className="sort-caret" /> : <ChevronDown size={11} className="sort-caret" />)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {v.entries.map((e) => (
            <tr key={e.path} className={`${v.selected.has(e.path) ? 'selected' : ''}${v.dropTarget === e.path ? ' drop' : ''}`} {...itemProps(v, e, click)}>
              <td className="c-name">
                <span className="fl-name fi-hit">
                  <span className="fl-icon">{entryIcon(e, 16)}</span>
                  {v.renaming === e.path ? (
                    <RenameField initial={e.name} onDone={(n) => v.commitRename(e, n)} onCancel={v.cancelRename} />
                  ) : (
                    <span className="fl-text">{e.name}</span>
                  )}
                </span>
              </td>
              <td className="dim">{formatDate(e.mtime)}</td>
              <td className="dim num">{e.kind === 'dir' || e.app ? '--' : formatSize(e.size)}</td>
              <td className="dim">{kindOf(e)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {band.node}
    </div>
  );
}

// ---------------------------------------------------------------- columns

function chainTo(path: string): string[] {
  const home = fs.dirs.home;
  const base = path === home || paths.isInside(path, home) ? home : '/';
  const out = [path];
  let p = path;
  while (p !== base && p !== '/') {
    p = paths.dirname(p);
    out.unshift(p);
  }
  return out;
}

function DirColumn({ dir, active, v, last, focusRef }: { dir: string; active: string | null; v: ViewProps; last: boolean; focusRef?: React.RefObject<HTMLDivElement | null> }) {
  const listing = useDir(dir);
  const { click } = useSelection(v);
  const items = listing.entries
    .filter((e) => v.showHidden || (!e.name.startsWith('.') && !e.hidden))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return (
    <div className={`fc-col${last ? ' last' : ''}`} ref={focusRef} {...(dir !== fs.dirs.applications ? v.dropHandlers(dir) : {})} data-finder-dir={dir}>
      {items.map((e) => {
        const isActive = e.path === active || (last && v.selected.has(e.path));
        const props = itemProps({ ...v, entries: items }, e, (entry, ev) => {
          if (entry.kind === 'dir' && !entry.app) {
            v.navigate(entry.path);
          } else {
            if (!last) v.navigate(dir);
            click(entry, ev);
            if (!last) v.setSelected(new Set([entry.path]));
          }
        });
        return (
          <div key={e.path} className={`fc-row${isActive ? (last ? ' selected' : ' trail') : ''}${v.dropTarget === e.path ? ' drop' : ''}`} {...props}>
            <span className="fl-icon">{entryIcon(e, 16)}</span>
            {v.renaming === e.path ? (
              <RenameField initial={e.name} onDone={(n) => v.commitRename(e, n)} onCancel={v.cancelRename} />
            ) : (
              <span className="fl-text">{e.name}</span>
            )}
            {e.kind === 'dir' && !e.app && <ChevronRight size={12} className="fc-chev" />}
          </div>
        );
      })}
    </div>
  );
}

export function ColumnView(v: ViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const chain = chainTo(v.path);
  const file = v.entries.find((e) => v.selected.has(e.path) && (e.kind === 'file' || e.app));
  useLayoutEffect(() => {
    const el = root.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [v.path, file?.path]);
  useEffect(() => root.current?.focus({ preventScroll: true }), [v.path]);
  const onKey = (ev: React.KeyboardEvent) => {
    if (v.renaming) return;
    const list = v.entries;
    const cur = list.findIndex((x) => v.selected.has(x.path));
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (ev.metaKey || ev.ctrlKey) {
        if (ev.key === 'ArrowDown' && cur >= 0) v.open(list[cur]);
        return;
      }
      const next = cur < 0 ? 0 : Math.max(0, Math.min(list.length - 1, cur + (ev.key === 'ArrowDown' ? 1 : -1)));
      if (list[next]) v.setSelected(new Set([list[next].path]));
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      const sel = list[cur];
      if (sel?.kind === 'dir' && !sel.app) v.navigate(sel.path);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'Backspace') {
      ev.preventDefault();
      if (chain.length > 1) {
        const here = v.path;
        v.navigate(chain[chain.length - 2]);
        v.setSelected(new Set([here]));
      }
    }
  };
  return (
    <div ref={root} className="finder-columns" tabIndex={0} onKeyDown={onKey}>
      {chain.map((dir, i) => (
        <DirColumn key={dir} dir={dir} active={chain[i + 1] ?? null} v={v} last={i === chain.length - 1} />
      ))}
      {file && (
        <div className="fc-preview">
          <BigPreview entry={file} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- gallery

export function BigPreview({ entry, large = false }: { entry: FsEntry; large?: boolean }) {
  const ext = paths.extname(entry.name);
  const [src, setSrc] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    setText(null);
    let alive = true;
    if (entry.kind === 'file' && (IMAGE_EXT.includes(ext) || VIDEO_EXT.includes(ext))) void fs.url(entry.path).then((u) => alive && setSrc(u)).catch(() => undefined);
    else if (entry.kind === 'file' && TEXT_EXT.includes(ext) && entry.size < 300_000) void fs.readText(entry.path).then((t) => alive && setText(t.slice(0, 3000))).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [entry.path, entry.mtime, entry.kind, entry.size, ext]);
  let visual;
  if (src && VIDEO_EXT.includes(ext)) visual = <video src={src} controls className="bp-media" />;
  else if (src) visual = <img src={src} alt="" className="bp-media" draggable={false} />;
  else if (text !== null) visual = <pre className="bp-text">{text}</pre>;
  else visual = <div className="bp-icon">{entryIcon(entry, large ? 220 : 128)}</div>;
  return (
    <div className={`big-preview${large ? ' large' : ''}`}>
      <div className="bp-visual">{visual}</div>
      {!large && (
        <div className="bp-info">
          <div className="bp-name">{entry.name}</div>
          <div className="bp-kind">
            {kindOf(entry)}
            {entry.kind === 'file' && !entry.app ? ` — ${formatSize(entry.size)}` : ''}
          </div>
          {entry.mtime > 0 && (
            <div className="bp-meta">
              <span>Modified</span>
              <span>{formatDate(entry.mtime)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function GalleryView(v: ViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const { click, anchor } = useSelection(v);
  const onKey = useArrowKeys(v, root, () => 1, anchor);
  const current = v.entries.find((e) => v.selected.has(e.path)) ?? v.entries[0];
  useEffect(() => root.current?.focus({ preventScroll: true }), [v.path]);
  return (
    <div ref={root} className="finder-gallery" tabIndex={0} onKeyDown={onKey}>
      <div className="fg-stage">
        {current && (
          <>
            <BigPreview entry={current} large />
            <div className="fg-info">
              <div className="bp-name">{current.name}</div>
              <div className="bp-kind">
                {kindOf(current)}
                {current.kind === 'file' && !current.app ? ` — ${formatSize(current.size)}` : ''}
              </div>
              {current.mtime > 0 && <div className="bp-kind">Modified {formatDate(current.mtime)}</div>}
            </div>
          </>
        )}
      </div>
      <div className="fg-strip">
        {v.entries.map((e) => (
          <div key={e.path} className={`fg-thumb${e.path === current?.path ? ' selected' : ''}${v.dropTarget === e.path ? ' drop' : ''}`} {...itemProps(v, e, click)}>
            <EntryThumb entry={e} size={56} />
          </div>
        ))}
      </div>
    </div>
  );
}
