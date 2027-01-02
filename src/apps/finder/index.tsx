import {
  AppWindow,
  ArrowDownCircle,
  ChevronLeft,
  ChevronRight,
  CircleEllipsis,
  Columns3,
  FileText,
  Film,
  GalleryHorizontal,
  HardDrive,
  House,
  Image,
  LayoutGrid,
  List,
  Monitor,
  Music,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { APPS, appForExtension } from '../registry';
import { openInfo } from '../../icons/custom/actions';
import { fromEntry } from '../../icons/custom/subject';
import { canAccept, dropInto } from '../../shell/dnd';
import { newFolderIn, openEntry, revealInFinder, setDesktopPicture } from '../../shell/open';
import { confirmEmptyTrash, editCommand, useAppMenus } from '../../system/menus';
import { fs, IMAGE_EXT, kindOf, formatSize, onFsChange, paths, type FsEntry, type Volume } from '../../system/fs';
import { native } from '../../system/native';
import { sys } from '../../system/store';
import { copyText, eventPoint, toScreen, winOf } from '../../system/surface';
import type { AppProps, MenuDef, MenuItem } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { PromptSheet } from '../shared/Sheet';
import { finderClipboard, useFinderPrefs, type SortKey, type View } from './prefs';
import { ColumnView, GalleryView, IconView, ListView, type ViewProps } from './views';
import { useDir } from './useDir';
import './finder.css';

const sep: MenuItem = { separator: true };

function sortEntries(list: FsEntry[], key: SortKey, dir: 1 | -1): FsEntry[] {
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const by: Record<SortKey, (a: FsEntry, b: FsEntry) => number> = {
    name: (a, b) => coll.compare(a.name, b.name),
    mtime: (a, b) => a.mtime - b.mtime,
    size: (a, b) => (a.kind === 'dir' ? -1 : a.size) - (b.kind === 'dir' ? -1 : b.size),
    kind: (a, b) => coll.compare(kindOf(a), kindOf(b)) || coll.compare(a.name, b.name),
  };
  return [...list].sort((a, b) => by[key](a, b) * dir || coll.compare(a.name, b.name));
}

/** Puts text on the clipboard, if this page has the clipboard API. */
function copyToClipboard(text: string) {
  try {
    void copyText(text).catch(() => undefined);
  } catch {
    // No clipboard API (e.g. an insecure context).
  }
}

function displayName(p: string): string {
  if (p === '/') return 'Computer';
  if (p === fs.dirs.trash) return 'Trash';
  if (p === fs.dirs.home) return paths.basename(p);
  return paths.basename(p);
}

export default function Finder({ windowId, props }: AppProps) {
  const win = useWindow();
  const prefs = useFinderPrefs();
  const startPath = typeof props.path === 'string' ? props.path : fs.dirs.home;
  const [history, setHistory] = useState({ list: [startPath], idx: 0 });
  const path = history.list[history.idx];
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(typeof props.select === 'string' ? [props.select] : []));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<null | 'goto'>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const isTrash = path === fs.dirs.trash;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 180);
    return () => clearTimeout(t);
  }, [query]);

  // React to the window being re-targeted (e.g. revealInFinder on an open window).
  useEffect(() => {
    if (typeof props.path === 'string' && props.path !== path) go(props.path);
    if (typeof props.select === 'string') setSelected(new Set([props.select]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.path, props.select]);

  useEffect(() => {
    void fs.volumes().then(setVolumes).catch(() => undefined);
    return onFsChange(() => void fs.volumes().then(setVolumes).catch(() => undefined));
  }, []);

  const listing = useDir(path, debounced);
  const entries = useMemo(() => {
    const visible = prefs.showHidden ? listing.entries : listing.entries.filter((e) => !e.name.startsWith('.') && !e.hidden);
    return sortEntries(visible, prefs.sortKey, prefs.sortDir);
  }, [listing.entries, prefs.showHidden, prefs.sortKey, prefs.sortDir]);
  const selectedEntries = entries.filter((e) => selected.has(e.path));

  const title = debounced ? `Searching “${debounced}”` : displayName(path);
  useEffect(() => {
    win.setTitle(title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  // ---------- navigation ----------
  const go = useCallback((p: string) => {
    setHistory((h) => {
      if (h.list[h.idx] === p) return h;
      const list = [...h.list.slice(0, h.idx + 1), p];
      return { list, idx: list.length - 1 };
    });
    setSelected(new Set());
    setQuery('');
    setDebounced('');
    setRenaming(null);
  }, []);
  const back = () => history.idx > 0 && (setHistory({ ...history, idx: history.idx - 1 }), setSelected(new Set()));
  const forward = () => history.idx < history.list.length - 1 && (setHistory({ ...history, idx: history.idx + 1 }), setSelected(new Set()));
  const up = () => {
    if (path === '/') return;
    const parent = paths.dirname(path);
    go(parent);
    setSelected(new Set([path]));
  };

  const open = (e: FsEntry) => openEntry(e, go);
  const openSelected = () => selectedEntries.forEach((e) => open(e));

  // ---------- file operations ----------
  const fail = (title: string) => (err: unknown) =>
    sys().showAlert({ appId: 'finder', title, message: String((err as Error)?.message ?? err), buttons: [{ label: 'OK', primary: true }] });

  const trashSelected = async () => {
    const list = selectedEntries.filter((e) => !e.app);
    if (!list.length) return;
    if (isTrash) {
      sys().showAlert({
        appId: 'finder',
        title: `Are you sure you want to delete ${list.length === 1 ? `“${list[0].name}”` : `these ${list.length} items`}?`,
        message: 'This item will be deleted immediately. You can’t undo this action.',
        buttons: [{ label: 'Cancel' }, { label: 'Delete', destructive: true, primary: true, action: () => void deleteForever(list) }],
      });
      return;
    }
    for (const e of list) await fs.trash(e.path).catch(fail(`“${e.name}” couldn’t be moved to the Trash.`));
    setSelected(new Set());
  };
  const deleteForever = async (list: FsEntry[]) => {
    // Trashing an item that is already in the Trash deletes it for good.
    for (const e of list) await fs.trash(e.path).catch(fail(`“${e.name}” couldn’t be deleted.`));
    setSelected(new Set());
  };
  const putBack = async () => {
    for (const e of selectedEntries) await fs.putBack(e.path).catch(fail(`“${e.name}” couldn’t be put back.`));
  };
  const duplicate = async () => {
    const names = entries.map((e) => e.name);
    const made: string[] = [];
    for (const e of selectedEntries) {
      if (e.app) continue;
      const ext = e.kind === 'file' && e.name.includes('.') ? '.' + paths.extname(e.name) : '';
      const name = paths.uniqueName(`${ext ? paths.stem(e.name) : e.name} copy${ext}`, names);
      names.push(name);
      const to = paths.join(paths.dirname(e.path), name);
      await fs.copy(e.path, to).catch(fail(`“${e.name}” couldn’t be duplicated.`));
      made.push(to);
    }
    setSelected(new Set(made));
  };
  const newFolder = async () => {
    if (debounced || path === fs.dirs.applications || isTrash) return;
    try {
      const p = await newFolderIn(path);
      setSelected(new Set([p]));
      setRenaming(p);
    } catch (err) {
      fail('The folder couldn’t be created.')(err);
    }
  };
  const commitRename = async (entry: FsEntry, name: string) => {
    setRenaming(null);
    const n = name.trim();
    if (!n || n === entry.name) return;
    const err = paths.validName(n);
    if (err) {
      fail(`The name “${n}” can’t be used.`)(err);
      return;
    }
    const to = paths.join(paths.dirname(entry.path), n);
    try {
      await fs.rename(entry.path, to);
      setSelected(new Set([to]));
    } catch (e) {
      fail('The item couldn’t be renamed.')(e);
    }
  };
  const copySelected = () => {
    finderClipboard.paths = selectedEntries.map((e) => e.path);
    copyToClipboard(selectedEntries.map((e) => e.name).join('\n'));
  };
  const paste = async (move: boolean) => {
    if (!finderClipboard.paths.length || debounced || path === fs.dirs.applications) return;
    const names = entries.map((e) => e.name);
    const made: string[] = [];
    for (const src of finderClipboard.paths) {
      if (paths.isInside(path, src) || src === path) continue;
      const name = paths.uniqueName(paths.basename(src), names);
      names.push(name);
      const to = paths.join(path, name);
      if (move && !src.startsWith('/Applications/')) await fs.rename(src, to).catch(fail('The item couldn’t be moved.'));
      else await fs.copy(src, to).catch(fail('The item couldn’t be copied.'));
      made.push(to);
    }
    if (move) finderClipboard.paths = [];
    setSelected(new Set(made));
  };
  const getInfo = (e: FsEntry | null) => {
    // Apps get the Get Info window, where their icon can be changed.
    const subject = e && (e.app || e.external) ? fromEntry(e, sys().externalApps) : null;
    if (subject) return openInfo(subject);
    const target = e ?? { name: displayName(path), path, kind: 'dir' as const, size: 0, mtime: 0 };
    void (async () => {
      let size = target.size;
      if (target.kind === 'dir') {
        const kids = await fs.list(target.path).catch(() => []);
        size = kids.reduce((n, k) => n + (k.kind === 'file' ? k.size : 0), 0);
      }
      const lines = [
        `Kind: ${kindOf(target)}`,
        target.kind === 'file' || target.kind === 'dir' ? `Size: ${formatSize(size)}${target.kind === 'dir' ? ' (files in this folder)' : ''}` : '',
        `Where: ${paths.dirname(target.path)}`,
        target.mtime ? `Modified: ${new Date(target.mtime).toLocaleString()}` : '',
      ].filter(Boolean);
      sys().showAlert({ appId: 'finder', title: `${target.name} Info`, message: lines.join('\n'), buttons: [{ label: 'OK', primary: true }] });
    })();
  };
  const quickLook = () => {
    const list = selectedEntries.length ? selectedEntries : [];
    if (!list.length) return;
    sys().setQuickLook({ paths: list.map((e) => e.path), index: 0 });
  };

  // ---------- menus ----------
  const one = selectedEntries.length === 1 ? selectedEntries[0] : null;
  const canWrite = !debounced && path !== fs.dirs.applications && !isTrash;
  const setView = (v: View) => prefs.set({ view: v });
  const sortBy = (k: SortKey) => prefs.set(prefs.sortKey === k ? { sortDir: prefs.sortDir === 1 ? -1 : 1 } : { sortKey: k, sortDir: 1 });

  const goItems: MenuItem[] = [
    { label: 'Back', shortcut: '⌘[', disabled: history.idx === 0, action: back },
    { label: 'Forward', shortcut: '⌘]', disabled: history.idx >= history.list.length - 1, action: forward },
    { label: 'Enclosing Folder', shortcut: '⌘↑', disabled: path === '/', action: up },
    sep,
    { label: 'Documents', shortcut: '⇧⌘O', action: () => go(fs.dirs.documents) },
    { label: 'Desktop', shortcut: '⇧⌘D', action: () => go(fs.dirs.desktop) },
    { label: 'Downloads', shortcut: '⌥⌘L', action: () => go(fs.dirs.downloads) },
    { label: 'Home', shortcut: '⇧⌘H', action: () => go(fs.dirs.home) },
    { label: 'Computer', shortcut: '⇧⌘C', action: () => go('/') },
    { label: 'Applications', shortcut: '⇧⌘A', action: () => go(fs.dirs.applications) },
    sep,
    { label: 'Go to Folder…', shortcut: '⇧⌘G', action: () => setPrompt('goto') },
  ];

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New Finder Window', shortcut: '⌘N', action: () => sys().openWindow('finder', { path }) },
          { label: 'New Folder', shortcut: '⇧⌘N', disabled: !canWrite, action: () => void newFolder() },
          { label: 'Open', shortcut: '⌘O', disabled: !selectedEntries.length, action: openSelected },
          { label: 'Close Window', shortcut: '⌘W', action: () => win.close() },
          sep,
          { label: 'Get Info', shortcut: '⌘I', action: () => getInfo(one) },
          { label: 'Rename', disabled: !one || !!one.app || isTrash, action: () => one && setRenaming(one.path) },
          { label: 'Duplicate', shortcut: '⌘D', disabled: !selectedEntries.length || !canWrite, action: () => void duplicate() },
          { label: 'Quick Look', shortcut: '⌘Y', disabled: !selectedEntries.length, action: quickLook },
          sep,
          isTrash
            ? { label: 'Put Back', disabled: !selectedEntries.length, action: () => void putBack() }
            : { label: 'Move to Trash', shortcut: '⌘⌫', disabled: !selectedEntries.length || path === fs.dirs.applications, action: () => void trashSelected() },
          { label: 'Find', shortcut: '⌘F', action: () => searchRef.current?.focus() },
        ],
      },
      {
        title: 'Edit',
        items: [
          { label: 'Undo', shortcut: '⌘Z', action: () => editCommand('undo') },
          { label: 'Redo', shortcut: '⇧⌘Z', action: () => editCommand('redo') },
          sep,
          { label: 'Cut', shortcut: '⌘X', action: () => editCommand('cut') },
          {
            label: selectedEntries.length > 1 ? `Copy ${selectedEntries.length} Items` : one ? `Copy “${one.name}”` : 'Copy',
            shortcut: '⌘C',
            disabled: !selectedEntries.length,
            action: copySelected,
          },
          { label: 'Paste Item', shortcut: '⌘V', disabled: !canWrite, action: () => void paste(false) },
          { label: 'Move Item Here', shortcut: '⌥⌘V', disabled: !canWrite, action: () => void paste(true) },
          { label: 'Select All', shortcut: '⌘A', action: () => setSelected(new Set(entries.map((e) => e.path))) },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'as Icons', shortcut: '⌘1', checked: prefs.view === 'icons', action: () => setView('icons') },
          { label: 'as List', shortcut: '⌘2', checked: prefs.view === 'list', action: () => setView('list') },
          { label: 'as Columns', shortcut: '⌘3', checked: prefs.view === 'columns', action: () => setView('columns') },
          { label: 'as Gallery', shortcut: '⌘4', checked: prefs.view === 'gallery', action: () => setView('gallery') },
          sep,
          {
            label: 'Sort By',
            submenu: (
              [
                ['name', 'Name'],
                ['kind', 'Kind'],
                ['mtime', 'Date Modified'],
                ['size', 'Size'],
              ] as [SortKey, string][]
            ).map(([k, l]) => ({ label: l, checked: prefs.sortKey === k, action: () => prefs.set({ sortKey: k, sortDir: 1 }) })),
          },
          sep,
          { label: prefs.sidebar ? 'Hide Sidebar' : 'Show Sidebar', shortcut: '⌃⌘S', action: () => prefs.set({ sidebar: !prefs.sidebar }) },
          { label: prefs.pathBar ? 'Hide Path Bar' : 'Show Path Bar', shortcut: '⌥⌘P', action: () => prefs.set({ pathBar: !prefs.pathBar }) },
          { label: prefs.statusBar ? 'Hide Status Bar' : 'Show Status Bar', shortcut: '⌘/', action: () => prefs.set({ statusBar: !prefs.statusBar }) },
          { label: prefs.showHidden ? 'Hide Hidden Files' : 'Show Hidden Files', shortcut: '⇧⌘.', action: () => prefs.set({ showHidden: !prefs.showHidden }) },
        ],
      },
      { title: 'Go', items: goItems },
    ],
    [path, selected, entries, prefs, history, debounced, canWrite],
  );

  // ---------- context menus ----------
  const openWithItems = (e: FsEntry): MenuItem[] => {
    const ext = paths.extname(e.name);
    const def = appForExtension(ext);
    const apps = APPS.filter((a) => a.load && (a.opens?.includes(ext) || a.id === 'textedit' || a.id === 'preview'));
    const items: MenuItem[] = apps.map((a) => ({ label: a.id === def?.id ? `${a.name} (default)` : a.name, action: () => sys().launch(a.id, { path: e.path }) }));
    if (native) items.push(sep, { label: 'Windows Default App', action: () => void native!.shell.openPath(e.path) });
    return items;
  };

  const itemMenu = (e: FsEntry): MenuItem[] => {
    const list = selected.has(e.path) ? selectedEntries : [e];
    if (!selected.has(e.path)) setSelected(new Set([e.path]));
    const n = list.length;
    const items: MenuItem[] = [{ label: 'Open', action: () => list.forEach(open) }];
    if (e.kind === 'file' && !e.app && !e.external) items.push({ label: 'Open With', submenu: openWithItems(e) });
    items.push(sep);
    if (isTrash) {
      items.push({ label: 'Put Back', action: () => void Promise.all(list.map((x) => fs.putBack(x.path))).catch(fail('Couldn’t put back.')) });
      items.push({ label: 'Delete Immediately…', action: () => void trashSelected() });
    } else if (!e.app) {
      items.push({ label: 'Move to Trash', action: () => void Promise.all(list.map((x) => fs.trash(x.path))).catch(fail('Couldn’t move to the Trash.')) });
    }
    items.push(sep, { label: 'Get Info', action: () => getInfo(e) });
    if (!e.app && !isTrash) {
      items.push({ label: 'Rename', disabled: n > 1, action: () => setRenaming(e.path) });
      items.push({ label: 'Duplicate', action: () => void duplicate() });
    }
    items.push({ label: n > 1 ? `Quick Look ${n} Items` : `Quick Look “${e.name}”`, action: () => sys().setQuickLook({ paths: list.map((x) => x.path), index: 0 }) });
    items.push(sep, { label: n > 1 ? `Copy ${n} Items` : `Copy “${e.name}”`, action: () => ((finderClipboard.paths = list.map((x) => x.path)), copyToClipboard(list.map((x) => x.name).join('\n'))) });
    if (debounced) items.push({ label: 'Show in Enclosing Folder', action: () => revealInFinder(e.path) });
    if (e.kind === 'file' && IMAGE_EXT.includes(paths.extname(e.name))) items.push(sep, { label: 'Set Desktop Picture', action: () => void setDesktopPicture(e.path) });
    if (e.kind === 'dir') items.push(sep, { label: 'New Terminal at Folder', action: () => sys().openWindow('terminal', { cwd: e.path }) });
    if (native && !e.app) items.push(sep, { label: 'Show in File Explorer', action: () => void native!.shell.showInExplorer(e.path) });
    return items;
  };

  const backgroundMenu = (): MenuItem[] => {
    setSelected(new Set());
    const items: MenuItem[] = [];
    if (isTrash) {
      items.push({ label: 'Empty Trash', disabled: !entries.length, action: () => confirmEmptyTrash() });
      return items;
    }
    items.push({ label: 'New Folder', disabled: !canWrite, action: () => void newFolder() });
    items.push(sep, { label: 'Get Info', action: () => getInfo(null) });
    items.push(sep, {
      label: finderClipboard.paths.length > 1 ? `Paste ${finderClipboard.paths.length} Items` : 'Paste Item',
      disabled: !finderClipboard.paths.length || !canWrite,
      action: () => void paste(false),
    });
    items.push(sep, {
      label: 'View',
      submenu: (
        [
          ['icons', 'as Icons'],
          ['list', 'as List'],
          ['columns', 'as Columns'],
          ['gallery', 'as Gallery'],
        ] as [View, string][]
      ).map(([v, l]) => ({ label: l, checked: prefs.view === v, action: () => setView(v) })),
    });
    items.push({
      label: 'Sort By',
      submenu: (
        [
          ['name', 'Name'],
          ['kind', 'Kind'],
          ['mtime', 'Date Modified'],
          ['size', 'Size'],
        ] as [SortKey, string][]
      ).map(([k, l]) => ({ label: l, checked: prefs.sortKey === k, action: () => prefs.set({ sortKey: k, sortDir: 1 }) })),
    });
    if (!debounced && path !== fs.dirs.applications) items.push(sep, { label: 'New Terminal at Folder', action: () => sys().openWindow('terminal', { cwd: path }) });
    if (native && path !== fs.dirs.applications) items.push({ label: 'Show in File Explorer', action: () => void native!.shell.showInExplorer(path) });
    return items;
  };

  // ---------- keyboard ----------
  const typeBuf = useRef({ text: '', at: 0 });
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (renaming || (e.target as HTMLElement).closest('input, textarea')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Enter' && !mod) {
      e.preventDefault();
      if (one && !one.app && !isTrash) setRenaming(one.path);
      return;
    }
    if (e.key === ' ' && !mod) {
      e.preventDefault();
      quickLook();
      return;
    }
    if (e.key === 'Delete' && !mod) {
      e.preventDefault();
      void trashSelected();
      return;
    }
    if (e.key === 'Backspace' && !mod && prefs.view !== 'columns') {
      // Windows Explorer habit: Backspace goes up a level.
      e.preventDefault();
      up();
      return;
    }
    if (e.key.length === 1 && !mod && !e.altKey && /\S/.test(e.key)) {
      const now = Date.now();
      const buf = now - typeBuf.current.at > 900 ? e.key : typeBuf.current.text + e.key;
      typeBuf.current = { text: buf, at: now };
      const hit = entries.find((x) => x.name.toLowerCase().startsWith(buf.toLowerCase()));
      if (hit) setSelected(new Set([hit.path]));
    }
  };

  // ---------- drag and drop ----------
  const dropHandlers = (dir: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!canAccept(e) || dir === fs.dirs.applications) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = e.altKey || e.ctrlKey ? 'copy' : 'move';
      setDropTarget(dir);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropTarget((t) => (t === dir ? null : t));
    },
    onDrop: (e: React.DragEvent) => {
      if (!canAccept(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      if (dir === fs.dirs.trash) {
        const raw = e.dataTransfer.getData('application/x-yourmac-paths');
        if (raw) (JSON.parse(raw) as string[]).forEach((p) => void fs.trash(p).catch(fail('Couldn’t move to the Trash.')));
        return;
      }
      void dropInto(dir, e, e.altKey || e.ctrlKey).then((made) => dir === path && made.length && setSelected(new Set(made)));
    },
  });

  const viewProps: ViewProps = {
    path,
    entries,
    selected,
    setSelected,
    renaming,
    commitRename,
    cancelRename: () => setRenaming(null),
    open,
    navigate: go,
    itemMenu,
    dropHandlers,
    dropTarget,
    iconSize: prefs.iconSize,
    sortKey: prefs.sortKey,
    sortDir: prefs.sortDir,
    sortBy,
    searching: !!debounced,
    showHidden: prefs.showHidden,
  };

  const freeSpace = useMemo(() => {
    const vol = [...volumes].sort((a, b) => b.path.length - a.path.length).find((v) => path === v.path || paths.isInside(path, v.path) || v.path === '/');
    return vol?.free;
  }, [volumes, path]);

  let body: ReactNode;
  if (listing.error) {
    body = (
      <div className="empty-state">
        <b>The folder “{displayName(path)}” can’t be opened.</b>
        <span>{listing.error}</span>
      </div>
    );
  } else if (isTrash && native) {
    body = (
      <div className="empty-state">
        <Trash2 size={40} strokeWidth={1.2} />
        <b>Items you delete go to the Windows Recycle Bin.</b>
        <button className="btn" onClick={() => void native!.shell.openRecycleBin()}>
          Open Recycle Bin
        </button>
      </div>
    );
  } else if (!listing.loading && entries.length === 0 && prefs.view !== 'columns') {
    body = <div className="empty-state">{debounced ? <b>No Results</b> : isTrash ? <span>Trash is empty</span> : null}</div>;
  } else if (prefs.view === 'list' || debounced) {
    body = <ListView {...viewProps} />;
  } else if (prefs.view === 'columns') {
    body = <ColumnView {...viewProps} />;
  } else if (prefs.view === 'gallery') {
    body = <GalleryView {...viewProps} />;
  } else {
    body = <IconView {...viewProps} />;
  }

  return (
    <div className={`app finder${prefs.sidebar ? '' : ' no-sidebar'}`} data-testid="finder">
      {prefs.sidebar && (
        <Sidebar path={path} go={go} volumes={volumes} dropHandlers={dropHandlers} dropTarget={dropTarget} />
      )}
      <div className="app-col finder-main">
        <div className={`app-toolbar${prefs.sidebar ? '' : ' with-lights'}`} data-drag>
          <div className="tb-group">
            <button className="tb-btn" onClick={back} disabled={history.idx === 0} aria-label="Back" title="Back">
              <ChevronLeft size={20} strokeWidth={2} />
            </button>
            <button className="tb-btn" onClick={forward} disabled={history.idx >= history.list.length - 1} aria-label="Forward" title="Forward">
              <ChevronRight size={20} strokeWidth={2} />
            </button>
          </div>
          <div className="tb-title" data-drag>
            {title}
          </div>
          <div className="tb-spacer" data-drag />
          <div className="segmented finder-views" role="group" aria-label="View">
            {(
              [
                ['icons', LayoutGrid, 'Icons'],
                ['list', List, 'List'],
                ['columns', Columns3, 'Columns'],
                ['gallery', GalleryHorizontal, 'Gallery'],
              ] as const
            ).map(([v, Icon, label]) => (
              <button key={v} className={prefs.view === v ? 'on' : ''} onClick={() => setView(v)} aria-label={`View as ${label}`} title={label}>
                <Icon size={15} />
              </button>
            ))}
          </div>
          <button
            className="tb-btn"
            aria-label="Action"
            title="Action"
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const p = toScreen(winOf(e.currentTarget), r.left, r.bottom + 4);
              sys().openContextMenu(p.x, p.y, one ? itemMenu(one) : backgroundMenu());
            }}
          >
            <CircleEllipsis size={18} />
          </button>
          <label className="tb-search">
            <Search size={14} />
            <input
              ref={searchRef}
              value={query}
              placeholder="Search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQuery('');
                  contentRef.current?.querySelector<HTMLElement>('[tabindex]')?.focus();
                }
              }}
              aria-label="Search"
            />
            {query && (
              <button className="tb-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={11} strokeWidth={3} />
              </button>
            )}
          </label>
        </div>
        {isTrash && !native && (
          <div className="finder-banner">
            <span>Trash</span>
            <button className="btn small" disabled={!entries.length} onClick={() => confirmEmptyTrash()}>
              Empty
            </button>
          </div>
        )}
        <div
          ref={contentRef}
          className={`finder-content${dropTarget === path ? ' drop' : ''}`}
          data-finder-dir={canWrite ? path : undefined}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest('[data-path]')) return;
            e.preventDefault();
            const p = eventPoint(e.nativeEvent);
            sys().openContextMenu(p.x, p.y, backgroundMenu());
          }}
          {...(canWrite ? dropHandlers(path) : {})}
        >
          {body}
        </div>
        {prefs.pathBar && <PathBar path={path} go={go} />}
        {prefs.statusBar && (
          <div className="statusbar">
            {selectedEntries.length > 0 ? `${selectedEntries.length} of ${entries.length} selected` : `${entries.length} item${entries.length === 1 ? '' : 's'}`}
            {freeSpace !== undefined && `, ${formatSize(freeSpace)} available`}
          </div>
        )}
      </div>
      {prompt === 'goto' && (
        <PromptSheet
          title="Go to Folder"
          message="Type a path, for example ~/Documents or /Applications."
          initial={path}
          okLabel="Go"
          onCancel={() => setPrompt(null)}
          onOk={async (v) => {
            const target = paths.resolve(path, v, fs.dirs.home);
            const st = await fs.stat(target).catch(() => null);
            setPrompt(null);
            if (st?.kind === 'dir') go(target);
            else if (st) revealInFinder(target);
            else fail('The folder can’t be found.')(`No folder exists at ${target}.`);
          }}
        />
      )}
    </div>
  );
}

function Sidebar({
  path,
  go,
  volumes,
  dropHandlers,
  dropTarget,
}: {
  path: string;
  go: (p: string) => void;
  volumes: Volume[];
  dropHandlers: (dir: string) => Record<string, (e: React.DragEvent) => void>;
  dropTarget: string | null;
}) {
  const d = fs.dirs;
  const favorites: [string, string, ReactNode][] = [
    [d.applications, 'Applications', <AppWindow size={16} />],
    [d.desktop, 'Desktop', <Monitor size={16} />],
    [d.documents, 'Documents', <FileText size={16} />],
    [d.downloads, 'Downloads', <ArrowDownCircle size={16} />],
    [d.home, paths.basename(d.home) || 'Home', <House size={16} />],
    [d.pictures, 'Pictures', <Image size={16} />],
    [d.music, 'Music', <Music size={16} />],
    [d.movies, 'Movies', <Film size={16} />],
  ];
  const item = (p: string, label: string, icon: ReactNode, accept = true) => (
    <div
      key={p + label}
      className={`sb-item${p === path ? ' selected' : ''}${dropTarget === p ? ' drop' : ''}`}
      onClick={() => go(p)}
      title={p}
      {...(accept ? dropHandlers(p) : {})}
    >
      {icon}
      <span>{label}</span>
    </div>
  );
  return (
    <nav className="app-sidebar" data-drag>
      <div className="sb-section">Favorites</div>
      {favorites.filter(([p]) => p && p !== '/').map(([p, l, i]) => item(p, l, i, p !== d.applications))}
      <div className="sb-section">Locations</div>
      {volumes.map((v) => item(v.path, v.name, <HardDrive size={16} />))}
      {item(d.trash, 'Trash', <Trash2 size={16} />)}
    </nav>
  );
}

function PathBar({ path, go }: { path: string; go: (p: string) => void }) {
  const crumbs: { path: string; name: string }[] = [];
  let p = path;
  for (let guard = 0; guard < 64; guard++) {
    crumbs.unshift({ path: p, name: p === '/' ? 'Computer' : paths.basename(p) });
    if (p === '/') break;
    p = paths.dirname(p);
  }
  return (
    <div className="finder-pathbar">
      {crumbs.map((c, i) => (
        <span key={c.path} className="pb-crumb" onDoubleClick={() => go(c.path)} onClick={(e) => e.detail === 1 && i < crumbs.length - 1 && go(c.path)}>
          {i > 0 && <ChevronRight size={11} className="pb-sep" />}
          {c.path === '/' ? <HardDrive size={13} /> : null}
          {c.name}
        </span>
      ))}
    </div>
  );
}
