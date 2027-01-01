import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface CalEvent {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, empty for all-day */
  start?: string;
  end?: string;
  calendar: string;
  location?: string;
  notes?: string;
}

export const CALENDARS: Record<string, { name: string; color: string }> = {
  home: { name: 'Home', color: '#0a84ff' },
  work: { name: 'Work', color: '#bf5af2' },
  personal: { name: 'Personal', color: '#30d158' },
  family: { name: 'Family', color: '#ff9f0a' },
};

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

interface CalendarState {
  events: CalEvent[];
  add: (e: Omit<CalEvent, 'id'>) => string;
  update: (id: string, patch: Partial<CalEvent>) => void;
  remove: (id: string) => void;
}

export const useCalendar = create<CalendarState>()(
  persist(
    (set) => ({
      events: [],
      add: (e) => {
        const id = `ev-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        set((s) => ({ events: [...s.events, { ...e, id }] }));
        return id;
      },
      update: (id, patch) => set((s) => ({ events: s.events.map((e) => (e.id === id ? { ...e, ...patch } : e)) })),
      remove: (id) => set((s) => ({ events: s.events.filter((e) => e.id !== id) })),
    }),
    { name: 'yourmac.calendar' },
  ),
);

export function eventsOn(events: CalEvent[], date: string) {
  return events.filter((e) => e.date === date).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
}
