import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ReminderList {
  id: string;
  name: string;
  color: string;
}
export interface Reminder {
  id: string;
  listId: string;
  title: string;
  notes?: string;
  done: boolean;
  flagged: boolean;
  /** YYYY-MM-DD */
  due?: string;
  created: number;
}

interface RemindersState {
  lists: ReminderList[];
  items: Reminder[];
  addList: (name: string, color: string) => string;
  removeList: (id: string) => void;
  renameList: (id: string, name: string) => void;
  add: (listId: string, title: string) => string;
  update: (id: string, patch: Partial<Reminder>) => void;
  remove: (id: string) => void;
}

const id = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const useReminders = create<RemindersState>()(
  persist(
    (set) => ({
      lists: [
        { id: 'reminders', name: 'Reminders', color: '#0a84ff' },
        { id: 'shopping', name: 'Shopping', color: '#ff9f0a' },
      ],
      items: [
        { id: 'r1', listId: 'reminders', title: 'Try Mission Control (F3)', done: false, flagged: true, created: 1 },
        { id: 'r2', listId: 'reminders', title: 'Pick a wallpaper in System Settings', done: false, flagged: false, created: 2 },
        { id: 'r3', listId: 'shopping', title: 'Coffee beans', done: false, flagged: false, created: 3 },
      ],
      addList: (name, color) => {
        const lid = id('list');
        set((s) => ({ lists: [...s.lists, { id: lid, name, color }] }));
        return lid;
      },
      removeList: (lid) => set((s) => ({ lists: s.lists.filter((l) => l.id !== lid), items: s.items.filter((i) => i.listId !== lid) })),
      renameList: (lid, name) => set((s) => ({ lists: s.lists.map((l) => (l.id === lid ? { ...l, name } : l)) })),
      add: (listId, title) => {
        const rid = id('rem');
        set((s) => ({ items: [...s.items, { id: rid, listId, title, done: false, flagged: false, created: Date.now() }] }));
        return rid;
      },
      update: (rid, patch) => set((s) => ({ items: s.items.map((i) => (i.id === rid ? { ...i, ...patch } : i)) })),
      remove: (rid) => set((s) => ({ items: s.items.filter((i) => i.id !== rid) })),
    }),
    { name: 'yourmac.reminders' },
  ),
);
