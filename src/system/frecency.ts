/**
 * What the person opens from Spotlight and Launchpad, so that the apps they
 * use most, and above all the one they picked for the same query before,
 * move up among the matches.
 *
 * Keys are 'app:<id>' for built-in apps, 'ext:<target>' for Windows apps and
 * 'file:<path>' for files. Counts fade with a half-life, so an app used
 * daily last year does not beat one used daily this week.
 *
 * It is only a ranking hint: it lives in localStorage under one versioned
 * key, is capped in size, and data that does not parse is dropped instead of
 * migrated. The boost is meant to be added to a match score only; callers
 * must not add it to something that did not match.
 */

const STORAGE_KEY = 'yourmac.frecency.v1';
const HALF_LIFE_MS = 14 * 24 * 3600 * 1000;
const MAX_KEYS = 200;
const MAX_QUERIES_PER_KEY = 6;
const MAX_QUERY_LENGTH = 32;
/** Below this (about 80 days after a single launch) an entry is forgotten. */
const FORGET_BELOW = 0.02;
/** Boost from being used at all, however it was found. */
const USE_BOOST = 60;
/** Boost from having been picked for the query being typed. */
const QUERY_BOOST = 240;

interface Entry {
  /** Launches, faded to time `t`. */
  n: number;
  t: number;
  /** Query typed (trimmed, lower case) → [times picked for it faded to time, time]. */
  q: Record<string, [number, number]>;
}

interface Data {
  v: 1;
  items: Record<string, Entry>;
}

let cache: Data | null = null;

// Spotlight and Launchpad can live in different windows of the same origin;
// drop the copy here when another window writes.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) cache = null;
  });
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Reading `localStorage` throws when the browser blocks site storage.
    return null;
  }
}

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function parse(raw: string | null): Data {
  const data: Data = { v: 1, items: {} };
  if (!raw) return data;
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; items?: unknown };
    if (parsed?.v !== 1 || typeof parsed.items !== 'object' || parsed.items === null) return data;
    for (const [key, value] of Object.entries(parsed.items as Record<string, unknown>)) {
      const e = value as Partial<Entry> | null;
      if (!e || !num(e.n) || !num(e.t) || e.n <= 0) continue;
      const q: Entry['q'] = {};
      if (e.q && typeof e.q === 'object') {
        for (const [query, pair] of Object.entries(e.q)) {
          if (Array.isArray(pair) && num(pair[0]) && num(pair[1]) && pair[0] > 0) q[query.slice(0, MAX_QUERY_LENGTH)] = [pair[0], pair[1]];
        }
      }
      data.items[key] = { n: e.n, t: e.t, q };
    }
  } catch {
    // Not JSON: start over.
  }
  return data;
}

function load(): Data {
  if (!cache) cache = parse(storage()?.getItem(STORAGE_KEY) ?? null);
  return cache;
}

function save(data: Data) {
  cache = data;
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Storage full or blocked: keep the in-memory copy for this session.
  }
}

/** `n` launches at time `t`, faded to `now`. */
function faded(n: number, t: number, now: number): number {
  return now <= t ? n : n * Math.pow(2, -(now - t) / HALF_LIFE_MS);
}

function cleanQuery(query: string | undefined): string {
  return (query ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_QUERY_LENGTH);
}

/** Keeps the `max` largest entries by `weight`, dropping the rest from `record`. */
function keepTop<T>(record: Record<string, T>, max: number, weight: (v: T) => number) {
  const keys = Object.keys(record);
  if (keys.length <= max) return;
  keys.sort((a, b) => weight(record[b]) - weight(record[a]));
  for (const k of keys.slice(max)) delete record[k];
}

/** Call when an app or file is opened from Spotlight or Launchpad, with what was typed. */
export function recordLaunch(key: string, query?: string): void {
  const now = Date.now();
  const data = load();
  const prev = data.items[key];
  const entry: Entry = { n: (prev ? faded(prev.n, prev.t, now) : 0) + 1, t: now, q: { ...prev?.q } };
  // What was just opened, and the query that found it, always stay; the
  // least used others make room, or a new app could never get in once full.
  const q = cleanQuery(query);
  if (q) {
    const [c, t] = entry.q[q] ?? [0, now];
    delete entry.q[q];
    keepTop(entry.q, MAX_QUERIES_PER_KEY - 1, ([c2, t2]) => faded(c2, t2, now));
    entry.q[q] = [faded(c, t, now) + 1, now];
  }

  const items: Record<string, Entry> = {};
  for (const [k, e] of Object.entries(data.items)) {
    if (k !== key && faded(e.n, e.t, now) >= FORGET_BELOW) items[k] = e;
  }
  keepTop(items, MAX_KEYS - 1, (e) => faded(e.n, e.t, now));
  items[key] = entry;
  save({ v: 1, items });
}

/**
 * Points to add to a match's score: up to USE_BOOST for how often (and how
 * recently) it was opened, plus up to QUERY_BOOST when it was opened after
 * typing this query, a longer query starting with it, or a shorter one it
 * starts with. 0 for anything never opened.
 */
export function frecencyBoost(key: string, query?: string): number {
  const entry = load().items[key];
  if (!entry) return 0;
  const now = Date.now();
  // 1 - 2^-x climbs quickly for the first few uses and never passes 1.
  let boost = USE_BOOST * (1 - Math.pow(2, -faded(entry.n, entry.t, now) / 2));
  const q = cleanQuery(query);
  if (q) {
    let learned = 0;
    for (const [past, [c, t]] of Object.entries(entry.q)) {
      const weight = past === q ? 1 : past.startsWith(q) ? 0.7 : q.startsWith(past) ? 0.4 : 0;
      if (weight) learned = Math.max(learned, weight * (1 - Math.pow(2, -faded(c, t, now))));
    }
    boost += QUERY_BOOST * learned;
  }
  return boost;
}

/** Forgets every launch. */
export function clearFrecency(): void {
  cache = null;
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: there is nothing stored to remove.
  }
}
