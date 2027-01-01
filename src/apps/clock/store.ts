import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isReplaced } from '../../system/realApps';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';

export interface Alarm {
  id: string;
  /** HH:MM, 24-hour */
  time: string;
  label: string;
  enabled: boolean;
  /** Days of the week it repeats on, 0 = Sunday. Empty: once. */
  repeat: number[];
  /** Last minute it rang, so it rings once per minute. */
  lastRang?: string;
}

export interface Timer {
  id: string;
  label: string;
  /** Total length in ms. */
  total: number;
  /** When it ends while running. */
  endsAt?: number;
  /** Time left while paused. */
  left?: number;
}

interface ClockState {
  cities: string[];
  alarms: Alarm[];
  timers: Timer[];
  addCity: (tz: string) => void;
  removeCity: (tz: string) => void;
  addAlarm: (a: Omit<Alarm, 'id'>) => void;
  updateAlarm: (id: string, patch: Partial<Alarm>) => void;
  removeAlarm: (id: string) => void;
  addTimer: (ms: number, label: string) => void;
  pauseTimer: (id: string) => void;
  resumeTimer: (id: string) => void;
  removeTimer: (id: string) => void;
}

const uid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const useClock = create<ClockState>()(
  persist(
    (set) => ({
      cities: ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Asia/Tokyo'],
      alarms: [],
      timers: [],
      addCity: (tz) => set((s) => (s.cities.includes(tz) ? s : { cities: [...s.cities, tz] })),
      removeCity: (tz) => set((s) => ({ cities: s.cities.filter((c) => c !== tz) })),
      addAlarm: (a) => set((s) => ({ alarms: [...s.alarms, { ...a, id: uid('alarm') }].sort((x, y) => x.time.localeCompare(y.time)) })),
      updateAlarm: (id, patch) =>
        set((s) => ({ alarms: s.alarms.map((a) => (a.id === id ? { ...a, ...patch } : a)).sort((x, y) => x.time.localeCompare(y.time)) })),
      removeAlarm: (id) => set((s) => ({ alarms: s.alarms.filter((a) => a.id !== id) })),
      addTimer: (ms, label) => set((s) => ({ timers: [...s.timers, { id: uid('timer'), label, total: ms, endsAt: Date.now() + ms }] })),
      pauseTimer: (id) =>
        set((s) => ({ timers: s.timers.map((t) => (t.id === id && t.endsAt ? { ...t, left: Math.max(0, t.endsAt - Date.now()), endsAt: undefined } : t)) })),
      resumeTimer: (id) =>
        set((s) => ({ timers: s.timers.map((t) => (t.id === id && t.left !== undefined ? { ...t, endsAt: Date.now() + t.left, left: undefined } : t)) })),
      removeTimer: (id) => set((s) => ({ timers: s.timers.filter((t) => t.id !== id) })),
    }),
    { name: 'yourmac.clock' },
  ),
);

/** A soft synthesized chime (no recorded sounds are shipped). */
export function chime(times = 3) {
  const s = useSettings.getState();
  if (s.muted) return;
  try {
    const ctx = new AudioContext();
    const t0 = ctx.currentTime;
    for (let i = 0; i < times; i++) {
      for (const [f, d] of [
        [880, 0],
        [1318.5, 0.12],
      ]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        const start = t0 + i * 0.9 + d;
        g.gain.setValueAtTime(0, start);
        g.gain.linearRampToValueAtTime(0.3 * s.volume, start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.8);
        o.connect(g).connect(ctx.destination);
        o.start(start);
        o.stop(start + 0.85);
      }
    }
    window.setTimeout(() => void ctx.close(), times * 900 + 400);
  } catch {
    /* audio unavailable */
  }
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

let watching = false;
/**
 * Ring alarms and finish timers. Runs for as long as YourMac is open, even
 * with the Clock window closed; nothing rings while YourMac isn't running.
 */
export function startClockWatcher() {
  if (watching) return;
  watching = true;
  const check = () => {
    // When Windows' Clock replaces this one (src/system/realApps.ts), no window
    // shows these alarms, so nobody could stop one that rang: they stay saved
    // but do not ring.
    if (isReplaced('clock')) return;
    const now = new Date();
    const st = useClock.getState();
    const minuteKey = `${now.toDateString()} ${hm(now)}`;
    for (const a of st.alarms) {
      if (!a.enabled || a.time !== hm(now) || a.lastRang === minuteKey) continue;
      if (a.repeat.length && !a.repeat.includes(now.getDay())) continue;
      st.updateAlarm(a.id, { lastRang: minuteKey, enabled: a.repeat.length ? true : false });
      chime(4);
      sys().notify({ appId: 'clock', title: 'Alarm', body: a.label || a.time });
    }
    for (const t of st.timers) {
      if (t.endsAt && t.endsAt <= Date.now()) {
        useClock.setState((s) => ({ timers: s.timers.map((x) => (x.id === t.id ? { ...x, endsAt: undefined, left: 0 } : x)) }));
        chime(3);
        sys().notify({ appId: 'clock', title: 'Timer Done', body: t.label || 'Timer' });
      }
    }
  };
  check();
  window.setInterval(check, 1000);
}
