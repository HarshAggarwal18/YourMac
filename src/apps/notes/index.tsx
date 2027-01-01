import { CheckSquare, Folder as FolderIcon, FolderPlus, List, PanelLeft, Pin, Search, SquarePen, Trash2, Type, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { editCommand, useAppMenus } from '../../system/menus';
import { sys } from '../../system/store';
import { docOf, eventPoint, toScreen, winOf } from '../../system/surface';
import type { AppProps, MenuDef, MenuItem } from '../../system/types';
import { PromptSheet } from '../shared/Sheet';
import { noteText, sanitize, useNotes, type Note } from './store';
import './notes.css';

const TRASH = '__trash';

function groupLabel(ms: number): string {
  const day = 86400000;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t = today.getTime();
  if (ms >= t) return 'Today';
  if (ms >= t - day) return 'Yesterday';
  if (ms >= t - 7 * day) return 'Previous 7 Days';
  if (ms >= t - 30 * day) return 'Previous 30 Days';
  const d = new Date(ms);
  return d.getFullYear() === today.getFullYear() ? d.toLocaleString(undefined, { month: 'long' }) : String(d.getFullYear());
}

function shortDate(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (today.getTime() - ms < 7 * 86400000) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
}

export default function Notes({ windowId }: AppProps) {
  const store = useNotes();
  const [folder, setFolder] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sidebar, setSidebar] = useState(true);
  const [prompt, setPrompt] = useState<null | 'folder' | { rename: string }>(null);
  const editor = useRef<HTMLDivElement>(null);
  const loadedId = useRef<string | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return store.notes
      .filter((n) => (folder === TRASH ? n.deleted : !n.deleted && (folder === 'all' || n.folderId === folder)))
      .filter((n) => !q || noteText(n.html).toLowerCase().includes(q))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated);
  }, [store.notes, folder, query]);

  const selected = store.notes.find((n) => n.id === selectedId && visible.some((v) => v.id === n.id)) ?? visible[0] ?? null;
  const inTrash = folder === TRASH;

  // Load the selected note into the editor without clobbering the caret while typing.
  useLayoutEffect(() => {
    const el = editor.current;
    if (!el) return;
    if (!selected) {
      el.innerHTML = '';
      loadedId.current = null;
      return;
    }
    if (loadedId.current !== selected.id) {
      el.innerHTML = sanitize(selected.html);
      loadedId.current = selected.id;
    }
  }, [selected]);

  const save = () => {
    const el = editor.current;
    if (!el || !selected || inTrash) return;
    const html = el.innerHTML;
    if (html !== selected.html) store.updateNote(selected.id, { html, updated: Date.now() });
  };

  const newNote = () => {
    const target = folder === 'all' || folder === TRASH ? 'notes' : folder;
    if (folder === TRASH) setFolder('all');
    setQuery('');
    const nid = store.addNote(target, '<h1><br></h1>');
    setSelectedId(nid);
    winOf(editor.current).requestAnimationFrame(() => {
      const el = editor.current;
      if (!el) return;
      el.focus();
      const r = docOf(el).createRange();
      r.selectNodeContents(el.firstChild ?? el);
      r.collapse(true);
      const sel = winOf(el).getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    });
  };

  const deleteNote = (n: Note | null) => {
    if (!n) return;
    if (n.deleted) {
      sys().showAlert({
        appId: 'notes',
        title: 'Delete this note permanently?',
        message: 'You can’t undo this action.',
        buttons: [{ label: 'Cancel' }, { label: 'Delete', destructive: true, primary: true, action: () => store.purgeNote(n.id) }],
      });
    } else store.removeNote(n.id);
  };

  const format = (cmd: string, value?: string) => {
    if (inTrash) return;
    editor.current?.focus();
    docOf(editor.current).execCommand(cmd, false, value);
    save();
  };
  const block = (tag: 'h1' | 'h2' | 'h3' | 'div') => format('formatBlock', tag);
  const toggleChecklist = () => {
    if (inTrash) return;
    editor.current?.focus();
    const w = winOf(editor.current);
    const sel = w.getSelection();
    const node = sel?.anchorNode;
    const li = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('li') : null;
    const list = li?.parentElement;
    if (list?.tagName === 'UL' && list.classList.contains('checklist')) {
      list.classList.remove('checklist');
      w.document.execCommand('insertUnorderedList');
    } else {
      if (!list || list.tagName !== 'UL') w.document.execCommand('insertUnorderedList');
      const anchor = w.getSelection()?.anchorNode;
      const ul = anchor ? (anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement)?.closest('ul') : null;
      ul?.classList.add('checklist');
    }
    save();
  };

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New Note', shortcut: '⌘N', action: newNote },
          { label: 'New Folder', shortcut: '⇧⌘N', action: () => setPrompt('folder') },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => sys().close(windowId) },
          { separator: true },
          { label: selected?.pinned ? 'Unpin Note' : 'Pin Note', disabled: !selected || inTrash, action: () => selected && store.updateNote(selected.id, { pinned: !selected.pinned }) },
          { label: inTrash ? 'Delete Permanently' : 'Delete', shortcut: '⌘⌫', disabled: !selected, action: () => deleteNote(selected) },
        ],
      },
      {
        title: 'Edit',
        items: [
          { label: 'Undo', shortcut: '⌘Z', action: () => editCommand('undo') },
          { label: 'Redo', shortcut: '⇧⌘Z', action: () => editCommand('redo') },
          { separator: true },
          { label: 'Cut', shortcut: '⌘X', action: () => editCommand('cut') },
          { label: 'Copy', shortcut: '⌘C', action: () => editCommand('copy') },
          { label: 'Paste', shortcut: '⌘V', action: () => editCommand('paste') },
          { label: 'Select All', shortcut: '⌘A', action: () => editCommand('selectAll') },
        ],
      },
      {
        title: 'Format',
        items: [
          { label: 'Title', shortcut: '⇧⌘T', action: () => block('h1') },
          { label: 'Heading', shortcut: '⇧⌘H', action: () => block('h2') },
          { label: 'Subheading', shortcut: '⇧⌘J', action: () => block('h3') },
          { label: 'Body', shortcut: '⇧⌘B', action: () => block('div') },
          { separator: true },
          { label: 'Checklist', shortcut: '⇧⌘L', action: toggleChecklist },
          { label: 'Bulleted List', shortcut: '⇧⌘7', action: () => format('insertUnorderedList') },
          { label: 'Numbered List', shortcut: '⇧⌘9', action: () => format('insertOrderedList') },
          { separator: true },
          { label: 'Bold', shortcut: '⌘B', action: () => format('bold') },
          { label: 'Italic', shortcut: '⌘I', action: () => format('italic') },
          { label: 'Underline', shortcut: '⌘U', action: () => format('underline') },
          { label: 'Strikethrough', shortcut: '⇧⌘X', action: () => format('strikeThrough') },
        ],
      },
      {
        title: 'View',
        items: [{ label: sidebar ? 'Hide Folders' : 'Show Folders', shortcut: '⌥⌘S', action: () => setSidebar((v) => !v) }],
      },
    ],
    [selected, inTrash, sidebar, folder],
  );

  // Save when the window closes.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => saveRef.current(), []);

  const counts = (fid: string) => store.notes.filter((n) => !n.deleted && (fid === 'all' || n.folderId === fid)).length;
  const trashCount = store.notes.filter((n) => n.deleted).length;

  const folderMenu = (fid: string): MenuItem[] => [
    { label: 'Rename Folder', disabled: fid === 'notes', action: () => setPrompt({ rename: fid }) },
    {
      label: 'Delete Folder',
      disabled: fid === 'notes',
      action: () =>
        sys().showAlert({
          appId: 'notes',
          title: 'Delete this folder?',
          message: 'Its notes will be moved to Recently Deleted.',
          buttons: [{ label: 'Cancel' }, { label: 'Delete', destructive: true, primary: true, action: () => (store.removeFolder(fid), setFolder('all')) }],
        }),
    },
  ];

  let lastGroup = '';
  return (
    <div className="app notes" data-testid="notes">
      {sidebar && (
        <nav className="app-sidebar notes-sidebar" data-drag>
          <div className="sb-section">On My Computer</div>
          <div className={`sb-item${folder === 'all' ? ' selected' : ''}`} onClick={() => setFolder('all')}>
            <FolderIcon size={16} />
            <span>All Notes</span>
            <span className="sb-badge">{counts('all')}</span>
          </div>
          {store.folders.map((f) => (
            <div
              key={f.id}
              className={`sb-item${folder === f.id ? ' selected' : ''}`}
              onClick={() => setFolder(f.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                const p = eventPoint(e.nativeEvent);
                sys().openContextMenu(p.x, p.y, folderMenu(f.id));
              }}
            >
              <FolderIcon size={16} />
              <span>{f.name}</span>
              <span className="sb-badge">{counts(f.id)}</span>
            </div>
          ))}
          {trashCount > 0 && (
            <div className={`sb-item${folder === TRASH ? ' selected' : ''}`} onClick={() => setFolder(TRASH)}>
              <Trash2 size={16} />
              <span>Recently Deleted</span>
              <span className="sb-badge">{trashCount}</span>
            </div>
          )}
          <div className="tb-spacer" />
          <button className="notes-newfolder" onClick={() => setPrompt('folder')}>
            <FolderPlus size={15} /> New Folder
          </button>
        </nav>
      )}
      <div className="app-col notes-list-col">
        <div className={`app-toolbar${sidebar ? '' : ' with-lights'}`} data-drag>
          <button className="tb-btn" onClick={() => setSidebar((v) => !v)} aria-label="Toggle folders" title="Folders">
            <PanelLeft size={17} />
          </button>
          <div className="tb-spacer" data-drag />
          <button className="tb-btn" onClick={() => deleteNote(selected)} disabled={!selected} aria-label="Delete note" title="Delete">
            <Trash2 size={16} />
          </button>
        </div>
        <div className="notes-list">
          {visible.map((n) => {
            const label = n.pinned ? 'Pinned' : groupLabel(n.updated);
            const head = label !== lastGroup ? label : null;
            lastGroup = label;
            const text = noteText(n.html).split('\n').map((l) => l.trim()).filter(Boolean);
            return (
              <div key={n.id}>
                {head && <div className="nl-group">{head}</div>}
                <div
                  className={`nl-item${selected?.id === n.id ? ' selected' : ''}`}
                  onClick={() => (save(), setSelectedId(n.id))}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedId(n.id);
                    const p = eventPoint(e.nativeEvent);
                    sys().openContextMenu(p.x, p.y, [
                      ...(n.deleted ? [{ label: 'Recover', action: () => store.restoreNote(n.id) }] : [{ label: n.pinned ? 'Unpin Note' : 'Pin Note', action: () => store.updateNote(n.id, { pinned: !n.pinned }) }]),
                      {
                        label: 'Move to',
                        disabled: n.deleted,
                        submenu: store.folders.map((f) => ({ label: f.name, checked: f.id === n.folderId, action: () => store.updateNote(n.id, { folderId: f.id }) })),
                      },
                      { separator: true },
                      { label: n.deleted ? 'Delete Permanently' : 'Delete', action: () => deleteNote(n) },
                    ]);
                  }}
                >
                  <div className="nl-title">
                    {n.pinned && <Pin size={10} className="nl-pin" />}
                    {text[0] ?? 'New Note'}
                  </div>
                  <div className="nl-sub">
                    <span className="nl-date">{shortDate(n.updated)}</span>
                    <span className="nl-preview">{text[1] ?? 'No additional text'}</span>
                  </div>
                </div>
              </div>
            );
          })}
          {!visible.length && <div className="empty-state">{query ? 'No Results' : inTrash ? 'No Notes' : 'No Notes'}</div>}
        </div>
      </div>
      <div className="app-col notes-editor-col">
        <div className="app-toolbar" data-drag>
          <button className="tb-btn" onClick={newNote} aria-label="New note" title="New Note">
            <SquarePen size={17} />
          </button>
          <div className="tb-spacer" data-drag />
          <button
            className="tb-btn"
            aria-label="Format"
            title="Format"
            disabled={inTrash || !selected}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const p = toScreen(winOf(e.currentTarget), r.left, r.bottom + 4);
              sys().openContextMenu(p.x, p.y, [
                { label: 'Title', action: () => block('h1') },
                { label: 'Heading', action: () => block('h2') },
                { label: 'Subheading', action: () => block('h3') },
                { label: 'Body', action: () => block('div') },
                { separator: true },
                { label: 'Bold', action: () => format('bold') },
                { label: 'Italic', action: () => format('italic') },
                { label: 'Underline', action: () => format('underline') },
                { label: 'Strikethrough', action: () => format('strikeThrough') },
                { separator: true },
                { label: 'Bulleted List', action: () => format('insertUnorderedList') },
                { label: 'Numbered List', action: () => format('insertOrderedList') },
              ]);
            }}
          >
            <Type size={17} />
          </button>
          <button className="tb-btn" onClick={toggleChecklist} disabled={inTrash || !selected} aria-label="Checklist" title="Checklist">
            <CheckSquare size={16} />
          </button>
          <button className="tb-btn" onClick={() => format('insertUnorderedList')} disabled={inTrash || !selected} aria-label="Bulleted list" title="Bulleted List">
            <List size={17} />
          </button>
          <label className="tb-search">
            <Search size={13} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search notes" />
            {query && (
              <button className="tb-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={11} strokeWidth={3} />
              </button>
            )}
          </label>
        </div>
        {selected && <div className="notes-date">{new Date(selected.updated).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}</div>}
        <div
          ref={editor}
          className="notes-editor"
          contentEditable={!!selected && !inTrash}
          suppressContentEditableWarning
          spellCheck
          onInput={save}
          onBlur={save}
          onPaste={(e) => {
            // Paste as plain text so foreign markup never lands in a note.
            e.preventDefault();
            docOf(e.currentTarget).execCommand('insertText', false, e.clipboardData.getData('text/plain'));
          }}
          onClick={(e) => {
            const li = (e.target as HTMLElement).closest('ul.checklist > li') as HTMLElement | null;
            if (li && e.nativeEvent.offsetX < 22) {
              li.classList.toggle('done');
              save();
            }
          }}
          onKeyDown={(e) => {
            // Return on an empty checklist item ends the list, like Notes.
            if (e.key === 'Enter' && !e.shiftKey) {
              const w = winOf(e.currentTarget);
              const sel = w.getSelection();
              const node = sel?.anchorNode;
              const li = node ? (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('ul.checklist > li') : null;
              if (li && !li.textContent?.trim()) {
                e.preventDefault();
                w.document.execCommand('insertUnorderedList');
              } else if (li) {
                w.requestAnimationFrame(() => {
                  const cur = w.getSelection()?.anchorNode;
                  const nli = cur ? (cur.nodeType === 1 ? (cur as Element) : cur.parentElement)?.closest('li') : null;
                  nli?.classList.remove('done');
                });
              }
            }
          }}
          data-placeholder={selected ? '' : 'No note selected'}
          aria-label="Note"
        />
      </div>
      {prompt === 'folder' && (
        <PromptSheet
          title="New Folder"
          initial="New Folder"
          okLabel="OK"
          onCancel={() => setPrompt(null)}
          onOk={(name) => {
            setFolder(store.addFolder(name));
            setPrompt(null);
          }}
        />
      )}
      {prompt && typeof prompt === 'object' && (
        <PromptSheet
          title="Rename Folder"
          initial={store.folders.find((f) => f.id === prompt.rename)?.name ?? ''}
          okLabel="Rename"
          onCancel={() => setPrompt(null)}
          onOk={(name) => {
            store.renameFolder(prompt.rename, name);
            setPrompt(null);
          }}
        />
      )}
    </div>
  );
}

