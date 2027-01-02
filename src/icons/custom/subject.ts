/**
 * Which app an icon is for, and the keys your own icon for it is saved under
 * (electron/icons-core.cjs validOverrideKey checks them again):
 *
 *   app:<id>      a YourMac app (and the pack-only ids trash, trash-full, downloads, …)
 *   aumid:<id>    a Windows app id, lower case (Store apps, and programs that set one)
 *   exe:<path>    a program's full path, lower case (not for web apps or Store app frames)
 *   name:<name>   the app's name, compared without case or extra spaces
 *
 * An app is looked up by every key it has, in that order, so an icon set from
 * a desktop shortcut (which only has a name) also shows in the Dock.
 */
import type { ExtApp } from '../../shell/native/external';
import type { FsEntry } from '../../system/fs/types';
import type { ExternalApp } from '../../system/native';

export type IconSubject =
  | { kind: 'builtin'; appId: string; name?: string }
  | {
      kind: 'windows';
      name: string;
      aumid?: string;
      exe?: string;
      /** What native.apps.launch takes, when the app is installed. */
      target?: string;
      /** A browser-installed web app: it runs chrome.exe or msedge.exe, so it is never matched by program. */
      web?: boolean;
      /** Shown in Get Info ("Microsoft Store app", "Windows app", …). */
      kindLabel?: string;
    };

/** How names are compared (the same as cleanName in electron/icons-core.cjs). */
export const cleanName = (s: string | undefined | null): string =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const KIND_LABEL: Record<string, string> = {
  packaged: 'Microsoft Store app',
  desktop: 'Windows app',
  web: 'Web app',
  other: 'Windows app',
  shortcut: 'Shortcut',
};

export const builtinSubject = (appId: string): IconSubject => ({ kind: 'builtin', appId });

export function fromExternal(a: ExternalApp): IconSubject {
  return { kind: 'windows', name: a.name, aumid: a.aumid, exe: a.exe, target: a.target, web: a.kind === 'web', kindLabel: KIND_LABEL[a.kind ?? 'other'] };
}

export function fromExtApp(x: ExtApp): IconSubject {
  if (x.shortcut) return fromExternal(x.shortcut);
  return { kind: 'windows', name: x.name, aumid: x.windows[0]?.aumid ?? undefined, exe: x.exe || undefined, kindLabel: 'Windows app' };
}

/** A desktop or Finder entry: a YourMac app, an installed app's shortcut, or a program file. */
export function fromEntry(e: FsEntry, apps: readonly ExternalApp[]): IconSubject | null {
  if (e.app) return builtinSubject(e.app);
  if (!e.external) return null;
  const target = e.external.toLowerCase();
  const name = e.name.replace(/\.(lnk|url|exe|appref-ms)$/i, '');
  const hit = apps.find((a) => a.target.toLowerCase() === target) ?? apps.find((a) => cleanName(a.name) === cleanName(name));
  if (hit) return fromExternal(hit);
  return { kind: 'windows', name, exe: /\.exe$/i.test(e.external) ? e.external : undefined, kindLabel: /\.exe$/i.test(e.external) ? 'Windows app' : 'Shortcut' };
}

const WIN_EXE = /^([a-z]:\\|\\\\)[^\u0000-\u001f"<>|?*]{1,1024}\.exe$/;
const POSIX_EXE = /^\/[^\u0000-\u001f]{1,1024}$/;

function aumidKey(aumid: string | undefined): string | null {
  const id = aumid?.toLowerCase();
  if (!id || id.length > 1024 || /[\u0000-\u001f\u007f"/]/.test(id) || /^[\s\\-]/.test(id) || id.split('\\').some((p) => p.trim() === '..')) return null;
  return `aumid:${id}`;
}

function exeKey(exe: string | undefined, web: boolean | undefined): string | null {
  const p = exe?.toLowerCase();
  if (!p || web || /[\\/]applicationframehost\.exe$/.test(p)) return null;
  return WIN_EXE.test(p) || POSIX_EXE.test(p) ? `exe:${p}` : null;
}

function nameKey(name: string | undefined): string | null {
  const n = cleanName(name).slice(0, 200).trim();
  return n ? `name:${n}` : null;
}

/** Every key the app's own icon may be saved under, most specific first. */
export function subjectKeys(s: IconSubject): string[] {
  if (s.kind === 'builtin') return /^[a-z][a-z0-9-]{0,39}$/.test(s.appId) ? [`app:${s.appId}`] : [];
  return [aumidKey(s.aumid), exeKey(s.exe, s.web), nameKey(s.name)].filter((k): k is string => !!k);
}

/** The key a new custom icon is saved under. */
export const primaryKey = (s: IconSubject): string | undefined => subjectKeys(s)[0];

/** A stable identity for memoising (the same app gives the same string). */
export const subjectId = (s: IconSubject | null): string => (s ? `${s.kind}|${subjectKeys(s).join('|')}|${s.kind === 'windows' ? (s.target ?? '') : ''}` : '');
