import { useEffect, useRef } from 'react';
import { appFor } from '../apps/registry';
import { native } from './native';
import { currentWorkArea, sys, useSystem } from './store';
import { allSurfaces, focusedWindow, readText } from './surface';
import type { MenuDef, MenuItem } from './types';

/**
 * Register the menus of an app window. They show in the menu bar while the
 * window is focused, and their shortcuts work like on a Mac.
 */
export function useAppMenus(windowId: string, build: () => MenuDef[], deps: unknown[]) {
  const buildRef = useRef(build);
  buildRef.current = build;
  useEffect(() => {
    useSystem.getState().setMenus(windowId, buildRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowId, ...deps]);
  useEffect(() => () => useSystem.getState().setMenus(windowId, null), [windowId]);
}

/**
 * The document edit commands act on: the focused app window's surface (shell
 * mode, where a click in the menu bar may have moved keyboard focus there), else
 * the surface with keyboard focus. In classic mode, the page itself.
 */
function editDocument(): Document {
  const id = useSystem.getState().focusedId;
  const surface = id ? allSurfaces().find((x) => x.kind === 'window' && x.windowId === id) : undefined;
  return (surface?.win ?? focusedWindow() ?? window).document;
}

export function editCommand(cmd: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll') {
  const doc = editDocument();
  if (cmd === 'paste') {
    if (native) {
      void native.window.paste();
      return;
    }
    if (!doc.defaultView?.navigator.clipboard) return;
    readText(doc)
      .then((text) => doc.execCommand('insertText', false, text))
      .catch(() => undefined);
    return;
  }
  doc.execCommand(cmd);
}

const sep: MenuItem = { separator: true };

function appMenu(appId: string): MenuDef {
  const def = appFor(appId);
  const name = def?.name ?? 'Finder';
  const s = sys();
  const items: MenuItem[] = [
    {
      label: `About ${name}`,
      action: () =>
        s.showAlert({
          appId,
          title: name,
          message: 'Version 1.0\nPart of YourMac, an open-source desktop.',
          buttons: [{ label: 'OK', primary: true }],
        }),
    },
    sep,
    { label: 'Settings…', shortcut: '⌘,', action: () => s.launch('settings') },
    sep,
  ];
  if (appId === 'finder') {
    items.push({
      label: 'Empty Trash…',
      shortcut: '⇧⌘⌫',
      action: () => confirmEmptyTrash(),
    });
    items.push(sep);
  }
  items.push(
    { label: `Hide ${name}`, shortcut: '⌘H', action: () => s.hideApp(appId) },
    { label: 'Hide Others', shortcut: '⌥⌘H', action: () => s.hideOthers(appId) },
    { label: 'Show All', action: () => s.showAll() },
  );
  if (appId !== 'finder') {
    items.push(sep, { label: `Quit ${name}`, shortcut: '⌘Q', action: () => s.quitApp(appId) });
  }
  return { title: name, items };
}

export function confirmEmptyTrash() {
  void import('./fs').then(({ fs }) => {
    if (fs.kind === 'native') {
      void fs.emptyTrash();
      return;
    }
    sys().showAlert({
      appId: 'finder',
      title: 'Are you sure you want to permanently erase the items in the Trash?',
      message: 'You can’t undo this action.',
      buttons: [
        { label: 'Cancel' },
        { label: 'Empty Trash', primary: true, destructive: true, action: () => void fs.emptyTrash() },
      ],
    });
  });
}

function windowMenu(appId: string, windowId: string | null): MenuDef {
  const s = sys();
  const def = appFor(appId);
  const canResize = def?.resizable !== false;
  const win = windowId ? s.windows[windowId] : null;
  const tile = (t: Parameters<typeof s.tile>[1]) => () => windowId && s.tile(windowId, t);
  const mine = s.order.map((id) => s.windows[id]).filter((w) => w && w.appId === appId && w.phase !== 'closing');
  return {
    title: 'Window',
    items: [
      { label: 'Minimize', shortcut: '⌘M', disabled: !win || win.fullscreen, action: () => windowId && s.minimize(windowId) },
      { label: 'Zoom', disabled: !win || !canResize, action: () => windowId && s.toggleZoom(windowId) },
      { label: 'Fill', shortcut: '⌃⌥↩', disabled: !win || !canResize, action: tile('fill') },
      { label: 'Center', shortcut: '⌃⌥C', disabled: !win, action: () => windowId && centerWindow(windowId) },
      sep,
      {
        label: 'Move & Resize',
        disabled: !win || !canResize,
        submenu: [
          { label: 'Left', shortcut: '⌃⌥←', action: tile('left') },
          { label: 'Right', shortcut: '⌃⌥→', action: tile('right') },
          { label: 'Top', shortcut: '⌃⌥↑', action: tile('top') },
          { label: 'Bottom', shortcut: '⌃⌥↓', action: tile('bottom') },
          sep,
          { label: 'Top Left', action: tile('tl') },
          { label: 'Top Right', action: tile('tr') },
          { label: 'Bottom Left', action: tile('bl') },
          { label: 'Bottom Right', action: tile('br') },
          sep,
          { label: 'Return to Previous Size', action: () => windowId && restoreSize(windowId) },
        ],
      },
      {
        label: 'Full Screen Tile',
        disabled: !win || !canResize,
        submenu: [
          { label: 'Left of Screen', action: tile('left') },
          { label: 'Right of Screen', action: tile('right') },
        ],
      },
      sep,
      {
        label: 'Bring All to Front',
        action: () => s.activate(appId),
      },
      ...(mine.length ? [sep] : []),
      ...mine.map<MenuItem>((w) => ({ label: w.title || def?.name || 'Window', checked: w.id === windowId, action: () => s.focus(w.id) })),
    ],
  };
}

export function centerWindow(id: string) {
  const s = sys();
  const w = s.windows[id];
  if (!w) return;
  const a = currentWorkArea();
  s.setBounds(id, { x: Math.round(a.x + (a.w - w.w) / 2), y: Math.round(a.y + (a.h - w.h) / 2) });
}

function restoreSize(id: string) {
  const s = sys();
  const w = s.windows[id];
  if (w?.restore) s.setBounds(id, w.restore, false);
}

const DEFAULT_FILE = (appId: string, windowId: string | null): MenuDef => {
  const s = sys();
  const def = appFor(appId);
  return {
    title: 'File',
    items: [
      ...(def && !def.single && def.load
        ? [{ label: 'New Window', shortcut: '⌘N', action: () => s.openWindow(appId) } as MenuItem]
        : []),
      { label: 'Close Window', shortcut: '⌘W', disabled: !windowId, action: () => windowId && s.close(windowId) },
    ],
  };
};

const DEFAULT_EDIT: MenuDef = {
  title: 'Edit',
  items: [
    { label: 'Undo', shortcut: '⌘Z', action: () => editCommand('undo') },
    { label: 'Redo', shortcut: '⇧⌘Z', action: () => editCommand('redo') },
    sep,
    { label: 'Cut', shortcut: '⌘X', action: () => editCommand('cut') },
    { label: 'Copy', shortcut: '⌘C', action: () => editCommand('copy') },
    { label: 'Paste', shortcut: '⌘V', action: () => editCommand('paste') },
    { label: 'Select All', shortcut: '⌘A', action: () => editCommand('selectAll') },
    sep,
    { label: 'Emoji & Symbols', shortcut: '⌃⌘Space', disabled: true },
  ],
};

function viewMenu(windowId: string | null): MenuDef {
  const s = sys();
  const win = windowId ? s.windows[windowId] : null;
  return {
    title: 'View',
    items: [
      {
        label: win?.fullscreen ? 'Exit Full Screen' : 'Enter Full Screen',
        shortcut: '⌃⌘F',
        disabled: !win || appFor(win.appId)?.resizable === false,
        action: () => windowId && s.toggleFullscreen(windowId),
      },
    ],
  };
}

function helpMenu(appId: string): MenuDef {
  const name = appFor(appId)?.name ?? 'Finder';
  return {
    title: 'Help',
    items: [
      {
        label: `${name} Help`,
        action: () => sys().launch('browser', { url: 'https://github.com/HarshAggarwal18/YourMac#readme' }),
      },
      {
        label: 'Keyboard Shortcuts',
        action: () => {
          // The shortcuts file is part of the browser build's sample files; the
          // desktop app's Documents folder is the person's real one.
          if (native) {
            sys().launch('browser', { url: 'https://github.com/HarshAggarwal18/YourMac#keyboard-on-a-pc' });
            return;
          }
          void import('./fs').then(({ fs, paths }) =>
            sys().launch('textedit', { path: paths.join(fs.dirs.documents, 'Keyboard Shortcuts.md') }),
          );
        },
      },
    ],
  };
}

const STANDARD = ['File', 'Edit', 'View', 'Window', 'Help'];

/** The full menu bar for an app: app menu, standard menus and the app's own. */
export function menuBarFor(appId: string, windowId: string | null, appMenus: MenuDef[] | undefined): MenuDef[] {
  const own = new Map((appMenus ?? []).map((m) => [m.title, m]));
  const pick = (title: string, fallback: MenuDef | null) => own.get(title) ?? fallback;
  const out: MenuDef[] = [appMenu(appId)];
  const file = pick('File', DEFAULT_FILE(appId, windowId));
  const edit = pick('Edit', DEFAULT_EDIT);
  const view = pick('View', viewMenu(windowId));
  if (file) out.push(file);
  if (edit) out.push(edit);
  if (view) {
    // Every View menu ends with the full-screen command, like on a Mac.
    if (own.has('View')) {
      const fsItem = viewMenu(windowId).items[0];
      out.push({ ...view, items: [...view.items, { separator: true }, fsItem] });
    } else out.push(view);
  }
  for (const m of appMenus ?? []) if (!STANDARD.includes(m.title)) out.push(m);
  out.push(windowMenu(appId, windowId));
  out.push(pick('Help', helpMenu(appId))!);
  return out;
}

/** Flatten menus into the items that carry a shortcut. */
export function shortcutItems(menus: MenuDef[]): Extract<MenuItem, { label: string }>[] {
  const out: Extract<MenuItem, { label: string }>[] = [];
  const walk = (items: MenuItem[]) => {
    for (const it of items) {
      if ('separator' in it) continue;
      if (it.submenu) walk(it.submenu);
      if (it.shortcut && it.action && !it.disabled) out.push(it);
    }
  };
  menus.forEach((m) => walk(m.items));
  return out;
}
