/**
 * Which picture an app shows (pure; tests/unit/icon-resolve.test.ts):
 *
 * 1. Your own icon for it, looked up by each of its keys in order
 *    (src/icons/custom/subject.ts). "Use Default Icon" over a pack icon is
 *    saved as { default: true }: the app's own icon, packs ignored.
 * 2. Otherwise the first enabled icon pack, top to bottom, with an entry for
 *    it. Within a pack the best match wins (ties go to the entry listed first):
 *
 *      app id exact match (aumid)  60    app id pattern  50
 *      YourMac app id (app)        45
 *      program exact (exe)         40    program pattern 30
 *      name exact (name)           20    name pattern    10
 *
 *    Patterns use * and ? only, whole name, ignoring case. Entries made from a
 *    file name ("Google Chrome.png") are exact only. A pack entry for a YourMac
 *    app ("finder") also themes the Windows app that stands in for it (File
 *    Explorer), through ctx.roleIds.
 * 3. Otherwise null: the app's own icon is drawn.
 */
import type { IconStyle } from '../../system/themes';
import { parseIconMeta, type IconMeta } from '../iconFit';
import { cleanName, subjectKeys, type IconSubject } from './subject';
import type { IconPackInfo, IconsSnapshot, PackEntry } from './types';
import { customIconUrl, packIconUrl } from './urls';

export interface ResolveContext {
  look: IconStyle;
  /** Settings › Appearance › Icons: "Apply icon style to custom icons". */
  followLook: boolean;
  /** The YourMac app ids a Windows app stands in for (by its launch target). */
  roleIds?: (target: string | undefined) => readonly string[];
  /** A YourMac app's display name ("Finder"), also matched against pack names. */
  builtinName?: (appId: string) => string | undefined;
  /** Makes the URL of your own icon (the browser build uses blob: URLs). */
  customUrl?: (h: string, m: string) => string | null;
  /** Only this pack (the Settings preview). */
  onlyPack?: string;
}

export interface ResolvedIcon {
  src: string;
  meta: IconMeta | null;
  origin: 'custom' | 'pack';
  packId?: string;
  packName?: string;
  /** Recolour it like the look's icons (Clear, Tinted). */
  follow: boolean;
}

export interface MatchInput {
  aumid?: string;
  /** A program's file name ("chrome.exe"). */
  exe?: string;
  names: string[];
  appIds: string[];
}

const SCORE = { aumid: 60, aumidGlob: 50, app: 45, exe: 40, exeGlob: 30, name: 20, nameGlob: 10 } as const;
type Field = 'aumid' | 'exe' | 'name' | 'app';

const hasWild = (s: string) => /[*?]/.test(s);

/** A case-insensitive whole-string pattern: * any run of characters, ? one character; nothing else is special. */
export function globToRegExp(glob: string): RegExp {
  const body = cleanName(glob)
    .split('')
    .map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\/-]/g, '\\$&')))
    .join('');
  return new RegExp(`^${body}$`);
}

interface Compiled {
  exact: Record<Field, Map<string, number>>;
  globs: { idx: number; field: 'aumid' | 'exe' | 'name'; re: RegExp }[];
}

const compiled = new WeakMap<IconPackInfo, Compiled>();

/** Exact lookups plus a short list of patterns, made once per pack. */
function compile(pack: IconPackInfo): Compiled {
  const hit = compiled.get(pack);
  if (hit) return hit;
  const c: Compiled = { exact: { aumid: new Map(), exe: new Map(), name: new Map(), app: new Map() }, globs: [] };
  pack.entries.forEach((e, idx) => {
    for (const field of ['aumid', 'exe', 'name', 'app'] as Field[]) {
      for (const raw of e.match[field] ?? []) {
        const v = cleanName(raw);
        if (!v) continue;
        if (field !== 'app' && !e.literal && hasWild(v)) c.globs.push({ idx, field, re: globToRegExp(v) });
        else if (!c.exact[field].has(v)) c.exact[field].set(v, idx);
      }
    }
  });
  compiled.set(pack, c);
  return c;
}

/** The best entry of one pack for an app, or undefined. */
export function bestEntry(pack: IconPackInfo, input: MatchInput): PackEntry | undefined {
  const c = compile(pack);
  let best = -1;
  let score = 0;
  const offer = (idx: number | undefined, s: number) => {
    if (idx === undefined) return;
    if (s > score || (s === score && idx < best)) {
      score = s;
      best = idx;
    }
  };
  const aumid = input.aumid ? cleanName(input.aumid) : '';
  const exe = input.exe ? cleanName(input.exe) : '';
  const names = input.names.map(cleanName).filter(Boolean);
  if (aumid) offer(c.exact.aumid.get(aumid), SCORE.aumid);
  for (const id of input.appIds) offer(c.exact.app.get(cleanName(id)), SCORE.app);
  if (exe) offer(c.exact.exe.get(exe), SCORE.exe);
  for (const n of names) offer(c.exact.name.get(n), SCORE.name);
  for (const g of c.globs) {
    if (g.field === 'aumid' && aumid && g.re.test(aumid)) offer(g.idx, SCORE.aumidGlob);
    else if (g.field === 'exe' && exe && g.re.test(exe)) offer(g.idx, SCORE.exeGlob);
    else if (g.field === 'name' && names.some((n) => g.re.test(n))) offer(g.idx, SCORE.nameGlob);
  }
  return best < 0 ? undefined : pack.entries[best];
}

const fileOf = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** What an app offers to pack matching. */
export function matchInput(s: IconSubject, ctx: Pick<ResolveContext, 'roleIds' | 'builtinName'>): MatchInput {
  if (s.kind === 'builtin') {
    const display = s.name ?? ctx.builtinName?.(s.appId);
    return { appIds: [s.appId], names: display ? [s.appId, display] : [s.appId] };
  }
  const exe = s.exe && !s.web && !/[\\/]applicationframehost\.exe$/i.test(s.exe) ? fileOf(s.exe) : undefined;
  return { aumid: s.aumid, exe, names: [s.name], appIds: [...(ctx.roleIds?.(s.target) ?? [])] };
}

/** The picture an app shows instead of its own icon, or null for its own icon. */
export function resolveIcon(s: IconSubject | null, snap: IconsSnapshot, ctx: ResolveContext): ResolvedIcon | null {
  if (!s) return null;
  if (!ctx.onlyPack) {
    for (const key of subjectKeys(s)) {
      const o = snap.overrides[key];
      if (!o) continue;
      if ('default' in o) return null;
      const src = (ctx.customUrl ?? customIconUrl)(o.h, o.m);
      if (!src) continue;
      return { src, meta: parseIconMeta(`?${o.m}`), origin: 'custom', follow: ctx.followLook };
    }
  }
  const input = matchInput(s, ctx);
  for (const pack of snap.packs) {
    if (ctx.onlyPack ? pack.id !== ctx.onlyPack : !pack.enabled) continue;
    const e = bestEntry(pack, input);
    if (!e) continue;
    const variant = ctx.look !== 'default' ? e.variants?.[ctx.look] : undefined;
    const ref = variant ?? e.icon;
    const src = packIconUrl(pack.id, ref.h, ref.m);
    if (!src) continue;
    return { src, meta: parseIconMeta(`?${ref.m}`), origin: 'pack', packId: pack.id, packName: pack.name, follow: variant ? false : ctx.followLook || pack.looks === 'follow' };
  }
  return null;
}

/** Where an app's icon comes from, for Get Info. */
export type IconSource = { kind: 'default' } | { kind: 'custom' } | { kind: 'pack'; packId: string; packName: string } | { kind: 'forced-default'; packName?: string };

export function iconSource(s: IconSubject, snap: IconsSnapshot, ctx: ResolveContext): IconSource {
  for (const key of subjectKeys(s)) {
    const o = snap.overrides[key];
    if (!o) continue;
    if ('default' in o) {
      const pack = resolveIcon(s, { ...snap, overrides: {} }, ctx);
      return { kind: 'forced-default', packName: pack?.packName };
    }
    return { kind: 'custom' };
  }
  const r = resolveIcon(s, snap, ctx);
  return r && r.origin === 'pack' ? { kind: 'pack', packId: r.packId!, packName: r.packName! } : { kind: 'default' };
}

/** The override key that currently decides an app's icon, if any. */
export function overrideKeyOf(s: IconSubject, snap: IconsSnapshot): string | undefined {
  return subjectKeys(s).find((k) => snap.overrides[k]);
}

export const EMPTY_SNAPSHOT: IconsSnapshot = { version: 1, overrides: {}, packs: [] };
