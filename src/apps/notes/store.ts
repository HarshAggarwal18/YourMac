import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface Note {
  id: string;
  folderId: string;
  html: string;
  created: number;
  updated: number;
  pinned?: boolean;
  deleted?: boolean;
}

export interface Folder {
  id: string;
  name: string;
}

interface NotesState {
  folders: Folder[];
  notes: Note[];
  addFolder(name: string): string;
  renameFolder(id: string, name: string): void;
  removeFolder(id: string): void;
  addNote(folderId: string, html?: string): string;
  updateNote(id: string, patch: Partial<Note>): void;
  removeNote(id: string): void;
  restoreNote(id: string): void;
  purgeNote(id: string): void;
}

const id = () => Math.random().toString(36).slice(2, 10);
const now = Date.now();

const WELCOME = `<h1>Welcome to Notes</h1><div>Jot down ideas, lists and plans. Everything saves as you type and stays in this browser.</div><div><br></div><ul class="checklist"><li class="done">Open Notes</li><li>Press ⇧⌘L (Ctrl+Shift+L) for a checklist</li><li>Use Format › Title, Heading and Body</li></ul><div><br></div><div><b>Bold</b>, <i>italic</i>, <u>underline</u> and <s>strikethrough</s> work with the usual shortcuts.</div>`;
const IDEAS = `<h1>Weekend ideas</h1><ul><li>Try the Genie effect: minimize a window</li><li>Swipe between desktops with Ctrl + ←/→</li><li>Drag a window to the screen edge to tile it</li></ul>`;

export const useNotes = create<NotesState>()(
  persist(
    (set) => ({
      folders: [{ id: 'notes', name: 'Notes' }],
      notes: [
        { id: 'welcome', folderId: 'notes', html: WELCOME, created: now, updated: now, pinned: true },
        { id: 'ideas', folderId: 'notes', html: IDEAS, created: now - 86400000 * 2, updated: now - 86400000 * 2 },
      ],
      addFolder(name) {
        const f = { id: id(), name };
        set((s) => ({ folders: [...s.folders, f] }));
        return f.id;
      },
      renameFolder: (fid, name) => set((s) => ({ folders: s.folders.map((f) => (f.id === fid ? { ...f, name } : f)) })),
      removeFolder: (fid) =>
        set((s) => ({
          folders: s.folders.filter((f) => f.id !== fid),
          notes: s.notes.map((n) => (n.folderId === fid ? { ...n, deleted: true, updated: Date.now() } : n)),
        })),
      addNote(folderId, html = '') {
        const t = Date.now();
        const n: Note = { id: id(), folderId, html, created: t, updated: t };
        set((s) => ({ notes: [n, ...s.notes] }));
        return n.id;
      },
      updateNote: (nid, patch) => set((s) => ({ notes: s.notes.map((n) => (n.id === nid ? { ...n, ...patch } : n)) })),
      removeNote: (nid) => set((s) => ({ notes: s.notes.map((n) => (n.id === nid ? { ...n, deleted: true, pinned: false, updated: Date.now() } : n)) })),
      restoreNote: (nid) => set((s) => ({ notes: s.notes.map((n) => (n.id === nid ? { ...n, deleted: false, folderId: s.folders.some((f) => f.id === n.folderId) ? n.folderId : 'notes' } : n)) })),
      purgeNote: (nid) => set((s) => ({ notes: s.notes.filter((n) => n.id !== nid) })),
    }),
    { name: 'yourmac.notes', partialize: (s) => ({ folders: s.folders, notes: s.notes }) },
  ),
);

/** Plain text of a note's HTML, parsed in an inert document. */
export function noteText(html: string): string {
  const doc = new DOMParser().parseFromString(html.replace(/<\/(h1|h2|h3|div|p|li)>/g, '</$1>\n').replace(/<br\s*\/?>/g, '\n'), 'text/html');
  return doc.body.textContent ?? '';
}

const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'TEMPLATE', 'LINK', 'META']);
const ALLOWED = new Set(['H1', 'H2', 'H3', 'DIV', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'UL', 'OL', 'LI', 'SPAN', 'A', 'PRE', 'CODE', 'BLOCKQUOTE']);

/** Keep only formatting tags and the checklist classes. */
export function sanitize(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (el: Element) => {
    let i = 0;
    while (i < el.children.length) {
      const child = el.children[i];
      if (DROP.has(child.tagName)) {
        child.remove();
        continue;
      }
      if (!ALLOWED.has(child.tagName)) {
        // Unwrap, then look at the same position again.
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const keep = attr.name === 'class' || (child.tagName === 'A' && attr.name === 'href' && /^https?:/i.test(attr.value));
        if (!keep) child.removeAttribute(attr.name);
      }
      walk(child);
      i++;
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

export function noteTitle(html: string): string {
  const first = noteText(html)
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return first ?? 'New Note';
}
