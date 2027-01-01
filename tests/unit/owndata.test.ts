import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasOwnData, resetOwnDataCache } from '../../src/system/ownData';

// zustand's persist stores { state, version } under yourmac.<app>.
const store = new Map<string, string>();
const put = (app: string, state: unknown) => store.set(`yourmac.${app}`, JSON.stringify({ state, version: 0 }));

beforeEach(() => {
  store.clear();
  resetOwnDataCache();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe('built-in apps that hold the person’s own data', () => {
  it('a fresh install holds none', () => {
    for (const app of ['notes', 'calendar', 'reminders', 'clock']) expect(hasOwnData(app)).toBe(false);
  });

  it('the sample notes and reminders do not count', () => {
    put('notes', { folders: [{ id: 'notes', name: 'Notes' }], notes: [{ id: 'welcome', created: 5, updated: 5 }, { id: 'ideas', created: 1, updated: 1 }] });
    put('reminders', { lists: [{ id: 'reminders' }, { id: 'shopping' }], items: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] });
    put('calendar', { events: [] });
    put('clock', { alarms: [], timers: [] });
    for (const app of ['notes', 'calendar', 'reminders', 'clock']) expect(hasOwnData(app)).toBe(false);
  });

  it('counts a note, an edited sample note, an event, a reminder, a list, an alarm or a timer', () => {
    put('notes', { notes: [{ id: 'k3j2', created: 1, updated: 1 }] });
    put('calendar', { events: [{ id: 'ev-1' }] });
    put('reminders', { lists: [{ id: 'reminders' }, { id: 'list-x' }], items: [] });
    put('clock', { alarms: [], timers: [{ id: 'timer-1' }] });
    for (const app of ['notes', 'calendar', 'reminders', 'clock']) expect(hasOwnData(app)).toBe(true);
    resetOwnDataCache();
    put('notes', { notes: [{ id: 'welcome', created: 1, updated: 9 }] });
    expect(hasOwnData('notes')).toBe(true);
  });

  it('ignores unreadable storage and apps without data', () => {
    store.set('yourmac.notes', '{not json');
    expect(hasOwnData('notes')).toBe(false);
    expect(hasOwnData('finder')).toBe(false);
  });
});
