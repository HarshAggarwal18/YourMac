/**
 * Deep theme (Windhawk, opt-in): what the Settings pane shows, worked out from
 * the helper's deepTheme.status and deepTheme.run answers. Pure, so
 * tests/unit/deep-theme.test.ts can check it; src/shell/native/deepTheme.ts
 * asks the helper and src/apps/settings/DeepThemePane.tsx draws it.
 *
 * YourMac never ships Windhawk or its mods. The helper's elevated runner
 * installs the pinned Windhawk release and three mods, journals every change
 * first, and "Remove Deep theme" undoes exactly what YourMac did
 * (native/helper/src/deep_theme.rs, docs/deep-theme.md).
 */

export type DeepThemeState = 'none' | 'applied' | 'partial' | 'existing-1.7' | 'error';
export type DeepThemeAction = 'apply' | 'restore' | 'uninstall';

export interface DeepThemeMod {
  id: string;
  enabled: boolean;
  version: string;
}

export interface DeepThemeStatus {
  installed: boolean;
  version: string | null;
  cli: boolean;
  portable: boolean;
  installedByYourMac: boolean;
  /** YourMac's record in %ProgramData%\YourMac\deep-theme\journal.json, if any. */
  journal: Record<string, unknown> | null;
  mods: DeepThemeMod[];
  accountConfigActive: boolean;
  /** The person turned on Windhawk's caption-buttons customizer themselves (C1). */
  captionButtonsCustomizer: boolean;
  state: DeepThemeState;
  detail: string | null;
  /** A change is running in the helper right now. */
  running: boolean;
}

export interface DeepThemeModOutcome {
  id: string;
  ok: boolean;
  did: string[];
  error: string | null;
}

export interface DeepThemeResult {
  ok: boolean;
  cancelled: boolean;
  code: string | null;
  error: string | null;
  state: DeepThemeState | null;
  mods: DeepThemeModOutcome[];
  warnings: string[];
}

export interface DeepThemeProgress {
  step: string;
  detail: Record<string, unknown>;
}

/** The mods YourMac installs, as the helper's preset has them (checked against the Rust source by the unit test). */
export const RECOMMENDED_MODS: { id: string; version: string; name: string; summary: string; license: string }[] = [
  {
    id: 'windows-11-file-explorer-styler',
    version: '1.7.2',
    name: 'Windows 11 File Explorer Styler',
    summary: 'File Explorer gets a translucent glass window with a cleaner toolbar, tabs and address bar (theme “Translucent Explorer11”).',
    license: 'GPL-3.0',
  },
  {
    id: 'windows-11-notification-center-styler',
    version: '1.8',
    name: 'Windows 11 Notification Center Styler',
    summary: 'Notifications, the notification centre and the calendar get a frosted glass look (theme “OS26 Tahoe Glass”).',
    license: 'GPL-3.0',
  },
  {
    id: 'notifications-placement',
    version: '1.3',
    name: 'Notifications Placement',
    summary: 'Notification pop-ups appear at the top right, under the menu bar, like on a Mac.',
    license: 'GPL-3.0',
  },
];

export const WINDHAWK_RELEASE = { version: '2.0.0-beta.1', label: 'Windhawk 2.0 beta 1' };

const STATES: DeepThemeState[] = ['none', 'applied', 'partial', 'existing-1.7', 'error'];
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const bool = (v: unknown) => v === true;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The page for a mod on windhawk.net (Manual mode). Only ids the catalogue could have. */
export function modPageUrl(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) throw new Error('not a Windhawk mod id');
  return `https://windhawk.net/mods/${id}`;
}

/** deepTheme.status, checked field by field (it crosses a process boundary). */
export function parseStatus(raw: unknown): DeepThemeStatus | null {
  const o = obj(raw);
  if (!o) return null;
  const state = STATES.includes(o.state as DeepThemeState) ? (o.state as DeepThemeState) : 'error';
  const mods = Array.isArray(o.mods)
    ? o.mods
        .map(obj)
        .filter((m): m is Record<string, unknown> => !!m && typeof m.id === 'string')
        .map((m) => ({ id: m.id as string, enabled: bool(m.enabled), version: str(m.version) ?? '' }))
    : [];
  return {
    installed: bool(o.installed),
    version: str(o.version),
    cli: bool(o.cli),
    portable: bool(o.portable),
    installedByYourMac: bool(o.installedByYourMac),
    journal: obj(o.journal),
    mods,
    accountConfigActive: bool(o.accountConfigActive),
    captionButtonsCustomizer: bool(o.captionButtonsCustomizer),
    state,
    detail: str(o.detail),
    running: bool(o.running),
  };
}

/** deepTheme.run's answer (or the Error it turned into). */
export function parseResult(raw: unknown): DeepThemeResult {
  const o = obj(raw) ?? {};
  const state = STATES.includes(o.state as DeepThemeState) ? (o.state as DeepThemeState) : null;
  const mods = Array.isArray(o.mods)
    ? o.mods
        .map(obj)
        .filter((m): m is Record<string, unknown> => !!m && typeof m.id === 'string')
        .map((m) => ({
          id: m.id as string,
          ok: bool(m.ok),
          did: Array.isArray(m.did) ? m.did.filter((d): d is string => typeof d === 'string') : [],
          error: str(m.error),
        }))
    : [];
  return {
    ok: bool(o.ok),
    cancelled: bool(o.cancelled),
    code: str(o.code),
    error: str(o.error),
    state,
    mods,
    warnings: Array.isArray(o.warnings) ? o.warnings.filter((w): w is string => typeof w === 'string') : [],
  };
}

const modName = (id: string) => RECOMMENDED_MODS.find((m) => m.id === id)?.name ?? id;

/** The status line under the pane's title. */
export function statusLine(st: DeepThemeStatus | null): string {
  if (!st) return 'Checking…';
  if (st.running) return 'A change is running…';
  switch (st.state) {
    case 'applied':
      return `On. ${st.installedByYourMac ? 'Windhawk was installed by YourMac.' : 'It uses the Windhawk you already had.'}`;
    case 'partial':
      return `Partly on. ${st.detail ?? ''}`.trim();
    case 'existing-1.7':
      return `Windhawk ${st.version ?? '1.7'} is installed. YourMac changes nothing in it (Manual mode below).`;
    case 'error':
      return st.detail ?? 'Something is wrong with Windhawk on this PC.';
    default:
      if (st.installed && st.installedByYourMac) return 'Off. Windhawk, installed by YourMac, is still there; Remove Deep theme uninstalls it.';
      if (st.installed) return `Off. Windhawk ${st.version ?? ''} is installed; Install and apply adds the three mods to it.`.replace('  ', ' ');
      return 'Off. Nothing is installed.';
  }
}

const mb = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? (n / 1_000_000).toFixed(1) : '?');

/** One progress line from the helper (or the download) in plain words. */
export function progressText(p: DeepThemeProgress | null): string | null {
  if (!p) return null;
  const d = p.detail ?? {};
  switch (p.step) {
    case 'download':
      return `Downloading Windhawk from GitHub… ${mb(d.received)} of ${mb(d.total)} MB`;
    case 'elevate':
      return 'Waiting for the administrator prompt…';
    case 'start':
    case 'detect':
      return 'Looking at what is installed…';
    case 'verify':
      return 'Checking the installer’s checksum and digital signature…';
    case 'install':
      return 'Installing Windhawk (this can take a few minutes)…';
    case 'mods':
      return 'Asking Windhawk about its mods…';
    case 'mod':
      return `Setting up ${modName(String(d.id ?? ''))}…`;
    case 'install-mod':
      return `Installing ${modName(String(d.id ?? ''))} (Windhawk downloads it)…`;
    case 'restore-mod':
      return `Undoing ${modName(String(d.id ?? ''))}…`;
    case 'uninstall':
      return 'Uninstalling Windhawk…';
    case 'done':
      return 'Finishing…';
    default:
      return null;
  }
}

/** What to say when a run has finished. */
export function resultMessage(r: DeepThemeResult, action: DeepThemeAction): { ok: boolean; text: string } {
  if (r.cancelled) return { ok: false, text: 'The administrator prompt was declined, so nothing was changed.' };
  if (r.ok) {
    if (action === 'apply') return { ok: true, text: 'Deep theme is on. Open a File Explorer window to see it; notifications change the next time one appears.' };
    if (action === 'restore') return { ok: true, text: 'YourMac’s mods are removed and your own Windhawk settings are back.' };
    return { ok: true, text: 'Deep theme is removed.' };
  }
  const failed = r.mods.filter((m) => !m.ok && m.error).map((m) => `${modName(m.id)}: ${m.error}`);
  const base = r.error ?? (failed.length ? failed.join(' ') : 'It did not finish.');
  return { ok: false, text: base };
}

/** C1: YourMac's traffic lights step aside while the person's caption-buttons customizer is on. */
export function trafficLightsAllowed(st: DeepThemeStatus | null): boolean {
  return !st?.captionButtonsCustomizer;
}

export function canApply(st: DeepThemeStatus | null): boolean {
  return (
    !!st && !st.running && !st.portable && !st.accountConfigActive && st.state !== 'existing-1.7' && st.state !== 'applied' && !(st.installed && !st.cli)
  );
}

/** Something of YourMac's to remove: mods it set up, or a Windhawk it installed. */
export function canRemove(st: DeepThemeStatus | null): boolean {
  if (!st || st.running) return false;
  const mods = Array.isArray(st.journal?.mods) ? (st.journal!.mods as unknown[]).length : 0;
  return mods > 0 || st.installedByYourMac;
}
