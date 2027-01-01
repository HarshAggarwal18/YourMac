/**
 * Whether a built-in app holds something the person made in it.
 *
 * YourMac 2.1 on Windows had its own Notes, Calendar, Reminders and Clock. In
 * the Windows app those are replaced by the person's real apps (see
 * realApps.ts), but notes, events, reminders and alarms made in 2.1 live only
 * in YourMac's storage. A built-in app that holds such data stays listed, so
 * nothing the person made becomes unreachable and no alarm rings that they
 * cannot turn off. The sample content a fresh install starts with does not
 * count.
 */

/** Ids of the sample notes and reminders a fresh install starts with. */
const SAMPLE_NOTES = new Set(['welcome', 'ideas']);
const SAMPLE_REMINDERS = new Set(['r1', 'r2', 'r3']);
const SAMPLE_LISTS = new Set(['reminders', 'shopping']);

type Stored = Record<string, unknown>;

function read(key: string): Stored | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: unknown };
    return parsed && typeof parsed.state === 'object' && parsed.state ? (parsed.state as Stored) : null;
  } catch {
    return null;
  }
}

const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

const CHECKS: Record<string, (s: Stored) => boolean> = {
  notes: (s) => {
    const notes = list(s.notes);
    const created = notes.some((n) => !SAMPLE_NOTES.has(String(n.id)));
    // The two sample notes share one timestamp-free id; an edit shows up as an "updated" after "created".
    const edited = notes.some((n) => SAMPLE_NOTES.has(String(n.id)) && typeof n.updated === 'number' && typeof n.created === 'number' && n.updated > n.created);
    return created || edited || list(s.folders).length > 1;
  },
  calendar: (s) => list(s.events).length > 0,
  reminders: (s) => list(s.items).some((i) => !SAMPLE_REMINDERS.has(String(i.id))) || list(s.lists).some((l) => !SAMPLE_LISTS.has(String(l.id))),
  clock: (s) => list(s.alarms).length > 0 || list(s.timers).length > 0,
};

const cache = new Map<string, boolean>();

/** Whether the built-in app `appId` holds the person's own data. Read once per session. */
export function hasOwnData(appId: string): boolean {
  const check = CHECKS[appId];
  if (!check) return false;
  let answer = cache.get(appId);
  if (answer === undefined) {
    const state = read(`yourmac.${appId}`);
    answer = !!state && check(state);
    cache.set(appId, answer);
  }
  return answer;
}

/** For tests. */
export function resetOwnDataCache() {
  cache.clear();
}
