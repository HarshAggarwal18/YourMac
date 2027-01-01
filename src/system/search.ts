/**
 * Ranking used by Spotlight, Launchpad and the search box in System Settings.
 * Higher is better; 0 means no match.
 *
 * A name is matched in tiers, strongest first, and the first tier that hits
 * decides the score: exact name, an alias (aliases.ts), prefix of the name,
 * a name that only contains an alias's words, prefix of the name without its
 * vendor, prefix of a known alias, prefix of any word, initials, substring,
 * keyword, a typo away, and finally the letters in order ("ntpd" →
 * "Notepad"). Tiers never overlap, so a small bonus inside one can never lift
 * a result into the next.
 */
import { APP_ALIASES } from './aliases';
import { frecencyBoost } from './frecency';

const EXACT = 1000;
/** Same letters with different spacing: "vscode" for "VS Code", "7zip" for "7-Zip". */
const EXACT_COMPACT = 990;
const ALIAS = 960;
const PREFIX = 900;
/** "Sound settings" for "settings": below a real prefix such as Control Panel for "control". */
const ALIAS_LOOSE = 850;
const CORE_PREFIX = 830;
const ALIAS_PREFIX = 770;
const WORD_PREFIX = 740;
const INITIALS = 660;
const INITIALS_PREFIX = 630;
const SUBSTRING = 560;
const KEYWORD = 480;
const KEYWORD_WORD = 450;
const KEYWORD_SUBSTRING = 400;
const TYPO = 320;
/** Longest length penalty inside a tier; keeps the tiers apart. */
const MAX_PENALTY = 40;
/** Later fragments of one alias row are what fewer people mean. */
const ALIAS_STEP = 4;
/** Apps that aliases know about win ties against obscure ones ("gc" → Google Chrome, not Git CMD). */
const WELL_KNOWN = 5;

// ------------------------------------------------------------ normalising

/** Lower case, no accents, no ™ ® ©, anything but letters and digits collapsed to one space. `+` and `#` stay (Notepad++, C#). */
export function normalize(s: string): string {
  return (
    s
      // Before NFKD, which would turn ™ into "TM".
      .replace(/[™®©℠]/g, '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      // \p{M} keeps the vowel signs of scripts such as Devanagari.
      .replace(/[^\p{L}\p{N}\p{M}+#]+/gu, ' ')
      .trim()
  );
}

const compact = (s: string) => s.replace(/ /g, '');
const words = (s: string) => (s ? s.split(' ') : []);

const VENDORS = new Set(['microsoft', 'windows', 'adobe', 'google', 'mozilla']);
const VERSION_WORD = /^(v?\d+|x64|x86|arm64|bit|cc|preview|beta|dev|canary|insiders|nightly)$/;

/** The words that name the app itself: "Adobe Photoshop 2025" → photoshop, "PowerShell 7 (x64)" → powershell. */
function coreWords(name: string): string[] {
  const w = words(normalize(name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')));
  let start = 0;
  let end = w.length;
  while (end - start > 1 && VENDORS.has(w[start])) start++;
  while (end - start > 1 && VERSION_WORD.test(w[end - 1])) end--;
  return w.slice(start, end);
}

interface Prepared {
  norm: string;
  compact: string;
  /** Words of the name, plus the parts of camel-case words ("PowerPoint" → power, point). */
  words: string[];
  plainWords: string[];
  core: string;
  coreCompact: string;
  initials: string[];
}

const prepared = new Map<string, Prepared>();

function prepare(name: string): Prepared {
  let p = prepared.get(name);
  if (p) return p;
  const norm = normalize(name);
  const plainWords = words(norm);
  const camelWords = words(normalize(name.replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2')));
  const allWords = [...new Set([...plainWords, ...camelWords])];
  const initials = new Set<string>();
  for (const list of [plainWords, camelWords]) if (list.length > 1) initials.add(list.map((w) => w[0]).join(''));
  const core = coreWords(name).join(' ');
  p = { norm, compact: compact(norm), words: allWords, plainWords, core, coreCompact: compact(core), initials: [...initials] };
  // Names come from a fixed set of apps, panes and files; the cap only guards
  // against a long session of file searches.
  if (prepared.size > 5000) prepared.clear();
  prepared.set(name, p);
  return p;
}

// ------------------------------------------------------------ aliases

interface AliasTarget {
  words: string[];
  compact: string;
  /** Position in its alias row. */
  rank: number;
}

const ALIAS_MAP = new Map<string, AliasTarget[]>();
const KNOWN = new Set<string>();
for (const [typed, targets] of APP_ALIASES) {
  const list = targets.map((t, rank) => {
    const norm = normalize(t);
    KNOWN.add(compact(norm));
    return { words: words(norm), compact: compact(norm), rank };
  });
  for (const a of typed) {
    const key = compact(normalize(a));
    ALIAS_MAP.set(key, [...(ALIAS_MAP.get(key) ?? []), ...list]);
  }
}
const ALIAS_KEYS = [...ALIAS_MAP.keys()];

/** Whether `needle` appears in `hay` as whole, consecutive words. */
function hasWords(hay: string[], needle: string[]): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * `base` (less for later fragments) when the name without vendor and version
 * is one of `targets`, or with `loose` when the name merely contains a
 * target's words; 0 otherwise.
 */
function aliasScore(p: Prepared, targets: AliasTarget[], base: number, loose = false): number {
  let best = 0;
  for (const t of targets) {
    const hit = loose ? hasWords(p.plainWords, t.words) : p.coreCompact === t.compact;
    if (hit) best = Math.max(best, base - ALIAS_STEP * Math.min(3, t.rank));
  }
  return best;
}

// ------------------------------------------------------------ queries

interface Query {
  norm: string;
  compact: string;
  tokens: string[];
  aliases: AliasTarget[];
  aliasPrefixes: AliasTarget[];
  maxTypos: number;
}

let lastQuery: Query | null = null;

// Spotlight scores hundreds of names per keystroke with the same query, so
// the query side is worked out once.
function parseQuery(query: string): Query {
  const norm = normalize(query);
  if (lastQuery?.norm === norm) return lastQuery;
  const c = compact(norm);
  // "microsoft word" means the same as "word" when Office calls it just Word.
  const aliases = ALIAS_MAP.get(c) ?? ALIAS_MAP.get(compact(coreWords(query).join(' '))) ?? [];
  const aliasPrefixes: AliasTarget[] = [];
  if (c.length >= 3) for (const k of ALIAS_KEYS) if (k.length > c.length && k.startsWith(c)) aliasPrefixes.push(...ALIAS_MAP.get(k)!);
  const len = norm.length;
  lastQuery = { norm, compact: c, tokens: words(norm), aliases, aliasPrefixes, maxTypos: len >= 7 ? 2 : len >= 4 ? 1 : 0 };
  return lastQuery;
}

/** Every token starts a different word of the name ("vis code" → Visual Studio Code). */
function tokensStartWords(tokens: string[], nameWords: string[]): boolean {
  const used = new Set<number>();
  for (const t of tokens) {
    const i = nameWords.findIndex((w, idx) => !used.has(idx) && w.startsWith(t));
    if (i < 0) return false;
    used.add(i);
  }
  return true;
}

/** Damerau–Levenshtein distance (optimal string alignment), or `max + 1` once it is certainly above `max`. */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row.push(d);
      rowMin = Math.min(rowMin, d);
    }
    // No later row can get below this one's smallest value.
    if (rowMin > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length];
}

/** 1–2 typos against the whole name, a word, or the start of a longer word ("calcl" → Calculator). */
function typoScore(q: Query, p: Prepared): number {
  const max = q.maxTypos;
  if (!max) return 0;
  const n = q.norm.length;
  let whole = editDistance(q.norm, p.norm, max);
  let start = max + 1;
  for (const w of p.words) {
    whole = Math.min(whole, editDistance(q.norm, w, max));
    if (w.length > n) start = Math.min(start, editDistance(q.norm, w.slice(0, n), max));
  }
  const best = Math.min(whole, start);
  if (best > max) return 0;
  return TYPO - 40 * (best - 1) - (start < whole ? 10 : 0);
}

/** All letters of the query in order, better when they start words. */
function subsequenceScore(q: Query, p: Prepared): number {
  const t = p.norm;
  let ti = 0;
  let bonus = 0;
  for (const ch of q.compact) {
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return 0;
    if (idx === 0 || t[idx - 1] === ' ') bonus += 10;
    bonus -= Math.min(5, idx - ti);
    ti = idx + 1;
  }
  return Math.max(1, Math.min(199, 150 + bonus));
}

const penalty = (extra: number) => Math.min(MAX_PENALTY, Math.max(0, extra));

export interface MatchOptions {
  keywords?: readonly string[];
  /** Apply the app aliases and the well-known-app bonus. For app names only. */
  aliases?: boolean;
}

/** Score of `name` for `query`, 0 if it does not match at all. */
export function matchScore(query: string, name: string, opts: MatchOptions = {}): number {
  const q = parseQuery(query);
  if (!q.compact) return 0;
  const p = prepare(name);

  if (p.norm === q.norm) return EXACT;
  if (p.compact === q.compact) return EXACT_COMPACT;
  const aliases = opts.aliases ? q.aliases : [];
  if (aliases.length) {
    const s = aliasScore(p, aliases, ALIAS);
    if (s) return s;
  }

  const known = opts.aliases && KNOWN.has(p.coreCompact) ? WELL_KNOWN : 0;
  if (p.norm.startsWith(q.norm) || p.compact.startsWith(q.compact)) return PREFIX - penalty(p.compact.length - q.compact.length) + known;
  if (aliases.length) {
    const s = aliasScore(p, aliases, ALIAS_LOOSE, true);
    if (s) return s;
  }
  if (p.core.startsWith(q.norm) || p.coreCompact.startsWith(q.compact)) return CORE_PREFIX - penalty(p.coreCompact.length - q.compact.length) + known;
  if (opts.aliases && q.aliasPrefixes.length) {
    const s = aliasScore(p, q.aliasPrefixes, ALIAS_PREFIX);
    if (s) return s;
  }
  if (q.tokens.length === 1 ? p.words.some((w) => w.startsWith(q.norm)) : tokensStartWords(q.tokens, p.words)) {
    return WORD_PREFIX - penalty(p.compact.length - q.compact.length) + known;
  }
  if (q.compact.length >= 2) {
    if (p.initials.includes(q.compact)) return INITIALS + known;
    if (p.initials.some((i) => i.startsWith(q.compact))) return INITIALS_PREFIX + known;
  }
  if (p.norm.includes(q.norm) || p.compact.includes(q.compact)) return SUBSTRING - penalty(p.compact.length - q.compact.length) + known;

  for (const k of opts.keywords ?? []) {
    const kp = prepare(k);
    if (kp.norm.startsWith(q.norm)) return KEYWORD + known;
  }
  for (const k of opts.keywords ?? []) {
    const kp = prepare(k);
    if (q.tokens.length === 1 ? kp.words.some((w) => w.startsWith(q.norm)) : tokensStartWords(q.tokens, kp.words)) return KEYWORD_WORD + known;
    if (kp.norm.includes(q.norm)) return KEYWORD_SUBSTRING + known;
  }

  const typo = typoScore(q, p);
  if (typo) return typo + known;
  const sub = subsequenceScore(q, p);
  return sub ? sub + known : 0;
}

/** The original entry point: name and keywords, no aliases. Still used by System Settings and for panes, commands and files. */
export function score(query: string, text: string, keywords: readonly string[] = []): number {
  return matchScore(query, text, { keywords });
}

// ------------------------------------------------------------ ranking apps

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Alphabetical, the same on every machine (ties by exact spelling). */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Higher score first, then the shorter name, then alphabetical. */
export function compareRank(aScore: number, aName: string, bScore: number, bName: string): number {
  return bScore - aScore || aName.length - bName.length || compareNames(aName, bName);
}

export interface AppCandidate {
  /** Frecency key: 'app:<id>' or 'ext:<target>'. */
  key: string;
  name: string;
  keywords?: readonly string[];
}

/**
 * The apps that match `query`, best first. What the person opened before
 * only re-orders matches; it never brings in an app that does not match.
 */
export function rankApps<T extends AppCandidate>(query: string, items: readonly T[]): { item: T; score: number }[] {
  const out: { item: T; score: number }[] = [];
  for (const item of items) {
    const base = matchScore(query, item.name, { keywords: item.keywords, aliases: true });
    if (base > 0) out.push({ item, score: base + frecencyBoost(item.key, query) });
  }
  return out.sort((a, b) => compareRank(a.score, a.item.name, b.score, b.item.name) || compareNames(a.item.key, b.item.key));
}
