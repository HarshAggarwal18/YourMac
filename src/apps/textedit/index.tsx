import { useCallback, useEffect, useRef, useState } from 'react';
import { revealInFinder } from '../../shell/open';
import { fs, paths } from '../../system/fs';
import { editCommand, useAppMenus } from '../../system/menus';
import { setCloseGuard, sys } from '../../system/store';
import { docOf } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { PromptSheet, Sheet } from '../shared/Sheet';
import './textedit.css';

const CODE_EXT = ['js', 'ts', 'json', 'css', 'html', 'xml', 'yml', 'yaml', 'ini', 'log', 'csv'];

type SheetKind = null | 'save' | 'open';

export default function TextEditor({ windowId, props }: AppProps) {
  const win = useWindow();
  const [path, setPath] = useState<string | null>(typeof props.path === 'string' ? props.path : null);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [loaded, setLoaded] = useState(!props.path);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [fontSize, setFontSize] = useState(13);
  const [wrap, setWrap] = useState(true);
  const [find, setFind] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const afterSave = useRef<(() => void) | null>(null);
  const dirty = loaded && text !== saved;
  const name = path ? paths.basename(path) : 'Untitled';
  const mono = path ? CODE_EXT.includes(paths.extname(path)) : false;

  useEffect(() => {
    if (!path || loaded) return;
    fs.readText(path)
      .then((t) => {
        setText(t);
        setSaved(t);
        setLoaded(true);
      })
      .catch((e) => {
        setError(String(e?.message ?? e));
        setLoaded(true);
      });
  }, [path, loaded]);

  useEffect(() => {
    win.setTitle(dirty ? `${name} — Edited` : name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, dirty]);

  useEffect(() => {
    if (loaded && !error) area.current?.focus();
  }, [loaded, error]);

  const writeTo = useCallback(
    async (target: string) => {
      try {
        await fs.writeText(target, text);
        setPath(target);
        setSaved(text);
        win.setProps({ path: target });
        const next = afterSave.current;
        afterSave.current = null;
        next?.();
      } catch (e) {
        sys().showAlert({ appId: 'textedit', title: `The document “${paths.basename(target)}” couldn’t be saved.`, message: String((e as Error).message ?? e), buttons: [{ label: 'OK', primary: true }] });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text],
  );

  const save = () => {
    if (path) void writeTo(path);
    else setSheet('save');
  };

  // Ask before closing a window with unsaved changes.
  useEffect(() => {
    setCloseGuard(
      windowId,
      dirty
        ? () => {
            sys().showAlert({
              appId: 'textedit',
              title: `Do you want to keep the changes you made to the document “${name}”?`,
              message: 'Your changes will be lost if you don’t save them.',
              buttons: [
                { label: 'Don’t Save', destructive: true, action: () => sys().close(windowId, true) },
                { label: 'Cancel' },
                {
                  label: 'Save…',
                  primary: true,
                  action: () => {
                    afterSave.current = () => sys().close(windowId, true);
                    save();
                  },
                },
              ],
            });
            return false;
          }
        : null,
    );
    return () => setCloseGuard(windowId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, name, path, text]);

  const findNext = (needle: string, backwards = false) => {
    const el = area.current;
    if (!el || !needle) return;
    const hay = el.value.toLowerCase();
    const n = needle.toLowerCase();
    let at = backwards ? hay.lastIndexOf(n, el.selectionStart - 1) : hay.indexOf(n, el.selectionEnd);
    if (at < 0) at = backwards ? hay.lastIndexOf(n) : hay.indexOf(n);
    if (at < 0) return;
    el.focus();
    el.setSelectionRange(at, at + n.length);
    // Scroll the match into view.
    const before = el.value.slice(0, at).split('\n').length;
    el.scrollTop = Math.max(0, (before - 5) * fontSize * 1.45);
  };

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New', shortcut: '⌘N', action: () => sys().openWindow('textedit') },
          { label: 'Open…', shortcut: '⌘O', action: () => setSheet('open') },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
          { label: 'Save…', shortcut: '⌘S', action: save },
          { label: 'Save As…', shortcut: '⇧⌘S', action: () => setSheet('save') },
          { label: 'Revert to Saved', disabled: !dirty || !path, action: () => setText(saved) },
          { separator: true },
          { label: 'Show in Finder', disabled: !path, action: () => path && revealInFinder(path) },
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
          { label: 'Select All', shortcut: '⌘A', action: () => area.current?.select() },
          { separator: true },
          { label: 'Find…', shortcut: '⌘F', action: () => setFind(find ?? '') },
          { label: 'Find Next', shortcut: '⌘G', disabled: !find, action: () => find && findNext(find) },
          { label: 'Find Previous', shortcut: '⇧⌘G', disabled: !find, action: () => find && findNext(find, true) },
        ],
      },
      {
        title: 'Format',
        items: [
          { label: 'Bigger', shortcut: '⌘+', action: () => setFontSize((n) => Math.min(36, n + 1)) },
          { label: 'Smaller', shortcut: '⌘-', action: () => setFontSize((n) => Math.max(9, n - 1)) },
          { separator: true },
          { label: 'Wrap to Window', checked: wrap, action: () => setWrap((w) => !w) },
        ],
      },
    ],
    [path, dirty, text, saved, find, wrap],
  );

  return (
    <div className="textedit" data-testid="textedit">
      {find !== null && (
        <div className="te-find">
          <input
            autoFocus
            className="field"
            placeholder="Find"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') findNext(find, e.shiftKey);
              if (e.key === 'Escape') {
                setFind(null);
                area.current?.focus();
              }
            }}
            aria-label="Find"
          />
          <button className="btn" onClick={() => findNext(find, true)}>
            Previous
          </button>
          <button className="btn" onClick={() => findNext(find)}>
            Next
          </button>
          <button className="btn" onClick={() => setFind(null)}>
            Done
          </button>
        </div>
      )}
      {error ? (
        <div className="empty-state">
          <b>The document “{name}” couldn’t be opened.</b>
          <span>{error}</span>
        </div>
      ) : (
        <textarea
          ref={area}
          className={`te-area${mono ? ' mono' : ''}`}
          style={{ fontSize, whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowX: wrap ? 'hidden' : 'auto' }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={!mono}
          disabled={!loaded}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              docOf(e.currentTarget).execCommand('insertText', false, '\t');
            }
          }}
          aria-label="Document"
        />
      )}
      {sheet === 'save' && <SaveSheet initial={path ? paths.basename(path) : 'Untitled.txt'} onCancel={() => setSheet(null)} onSave={(p) => (setSheet(null), void writeTo(p))} />}
      {sheet === 'open' && (
        <PromptSheet
          title="Open"
          message="Type the path of a text file, for example ~/Documents/notes.txt"
          initial={path ? paths.dirname(path) + '/' : '~/Documents/'}
          okLabel="Open"
          onCancel={() => setSheet(null)}
          onOk={async (v) => {
            const target = paths.resolve(path ? paths.dirname(path) : fs.dirs.home, v, fs.dirs.home);
            const st = await fs.stat(target).catch(() => null);
            setSheet(null);
            if (st?.kind === 'file') sys().openWindow('textedit', { path: target });
            else sys().showAlert({ appId: 'textedit', title: 'The file couldn’t be opened.', message: `No file exists at ${target}.`, buttons: [{ label: 'OK', primary: true }] });
          }}
        />
      )}
    </div>
  );
}

function SaveSheet({ initial, onSave, onCancel }: { initial: string; onSave: (path: string) => void; onCancel: () => void }) {
  const d = fs.dirs;
  const places: [string, string][] = [
    [d.documents, 'Documents'],
    [d.desktop, 'Desktop'],
    [d.downloads, 'Downloads'],
    [d.home, 'Home'],
  ];
  const [where, setWhere] = useState(d.documents);
  const [nameValue, setName] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const submit = async () => {
    const n = nameValue.trim();
    const bad = paths.validName(n);
    if (!n || bad) return;
    const target = paths.join(where, n);
    const exists = await fs.stat(target).catch(() => null);
    if (exists) {
      sys().showAlert({
        appId: 'textedit',
        title: `“${n}” already exists. Do you want to replace it?`,
        message: 'A file with the same name already exists in this folder.',
        buttons: [{ label: 'Cancel' }, { label: 'Replace', destructive: true, primary: true, action: () => onSave(target) }],
      });
      return;
    }
    onSave(target);
  };
  return (
    <Sheet onCancel={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="sheet-row">
          <label>Save As:</label>
          <input ref={ref} className="field" style={{ flex: 1 }} value={nameValue} onChange={(e) => setName(e.target.value)} aria-label="File name" />
        </div>
        <div className="sheet-row">
          <label>Where:</label>
          <select className="field" value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Folder">
            {places.map(([p, l]) => (
              <option key={p} value={p}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="sheet-buttons">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!nameValue.trim()}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}
