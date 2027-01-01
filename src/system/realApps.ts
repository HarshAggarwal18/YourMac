/**
 * The person's own Windows apps standing in for YourMac's built-in copies.
 *
 * In the Windows desktop app Finder is File Explorer, Calculator is Windows'
 * Calculator, and so on: a built-in copy is hidden wherever apps are listed,
 * and launching it (from a desktop icon, a menu, the Dock, a notification)
 * opens the real app instead. A built-in copy with no real equivalent
 * installed stays. Launchpad, Mission Control and YourMac's own settings app
 * (shown as "YourMac Settings") are YourMac features and always stay.
 *
 * Everything is resolved against the installed-app list the main process
 * reports; nothing here guesses that an app exists.
 */
import { create } from 'zustand';
import { launchApp } from './appLaunch';
import { isWindowsApp, native, type DefaultBrowser, type ExternalApp } from './native';
import { DEFAULT_DOCK, settings } from './settings';
import { hasOwnData } from './ownData';
import { setLaunchRedirect, sys, useSystem } from './store';

/** Something a Mac user expects an app for, and the Windows apps that do it, best first. */
export type RealRole =
  | 'files'
  | 'browser'
  | 'mail'
  | 'photos'
  | 'calendar'
  | 'notes'
  | 'music'
  | 'store'
  | 'settings'
  | 'terminal'
  | 'textedit'
  | 'calculator'
  | 'camera'
  | 'taskmanager'
  | 'clock'
  | 'reminders';

/** One app that fills a role, recognised by its app id, else its exact name, else its program file. */
interface Candidate {
  aumid?: string[];
  name?: string[];
  exe?: string[];
}

const ROLES: Record<Exclude<RealRole, 'browser'>, Candidate[]> = {
  files: [{ aumid: ['Microsoft.Windows.Explorer'], name: ['File Explorer'], exe: ['explorer.exe'] }],
  mail: [
    { aumid: ['Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows'], name: ['Outlook (new)'] },
    { name: ['Outlook (classic)', 'Outlook', 'Microsoft Outlook'], exe: ['outlook.exe'] },
    { aumid: ['microsoft.windowscommunicationsapps_8wekyb3d8bbwe!microsoft.windowslive.mail'], name: ['Mail'] },
  ],
  photos: [{ aumid: ['Microsoft.Windows.Photos_8wekyb3d8bbwe!App'], name: ['Photos', 'Microsoft Photos'] }],
  calendar: [
    { aumid: ['Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows'], name: ['Outlook (new)'] },
    { aumid: ['microsoft.windowscommunicationsapps_8wekyb3d8bbwe!microsoft.windowslive.calendar'], name: ['Calendar'] },
  ],
  notes: [
    { aumid: ['Microsoft.MicrosoftStickyNotes_8wekyb3d8bbwe!App'], name: ['Sticky Notes', 'Microsoft Sticky Notes'] },
    { aumid: ['Microsoft.Office.OneNote_8wekyb3d8bbwe!microsoft.onenoteim'], name: ['OneNote', 'OneNote for Windows 10', 'Microsoft OneNote'], exe: ['onenote.exe'] },
  ],
  music: [
    { aumid: ['Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'], name: ['Media Player'] },
    { aumid: ['SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'], name: ['Spotify'], exe: ['spotify.exe'] },
  ],
  store: [{ aumid: ['Microsoft.WindowsStore_8wekyb3d8bbwe!App'], name: ['Microsoft Store'] }],
  settings: [{ aumid: ['windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel'], name: ['Settings'] }],
  terminal: [
    { aumid: ['Microsoft.WindowsTerminal_8wekyb3d8bbwe!App'], name: ['Terminal', 'Windows Terminal'] },
    { aumid: ['Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe!App'], name: ['Terminal Preview'] },
    { name: ['Windows PowerShell'], exe: ['powershell.exe'] },
  ],
  textedit: [{ aumid: ['Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'], name: ['Notepad'], exe: ['notepad.exe'] }],
  calculator: [{ aumid: ['Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'], name: ['Calculator'] }],
  camera: [{ aumid: ['Microsoft.WindowsCamera_8wekyb3d8bbwe!App'], name: ['Camera'] }],
  taskmanager: [{ name: ['Task Manager'], exe: ['taskmgr.exe'] }],
  clock: [{ aumid: ['Microsoft.WindowsAlarms_8wekyb3d8bbwe!App'], name: ['Clock', 'Alarms & Clock'] }],
  reminders: [{ aumid: ['Microsoft.Todos_8wekyb3d8bbwe!App'], name: ['Microsoft To Do', 'To Do'] }],
};

/** Built-in app -> the roles whose real app replaces it, tried in order. */
export const REPLACED_BY: Readonly<Record<string, readonly RealRole[]>> = {
  finder: ['files'],
  browser: ['browser'],
  // Sticky Notes or OneNote, else Notepad.
  notes: ['notes', 'textedit'],
  textedit: ['textedit'],
  terminal: ['terminal'],
  calculator: ['calculator'],
  camera: ['camera'],
  music: ['music'],
  preview: ['photos'],
  activity: ['taskmanager'],
  calendar: ['calendar'],
  reminders: ['reminders'],
  clock: ['clock'],
};

/**
 * Targets that work even when the app list does not have the app: File
 * Explorer and Windows Settings are part of Windows.
 */
const FIXED_TARGET: Partial<Record<RealRole, string>> = {
  files: 'shell:AppsFolder\\Microsoft.Windows.Explorer',
  settings: 'ms-settings:',
};

/** The Windows app's default Dock, Mac order: Finder, Launchpad, browser, Mail, Photos, ... Trash is added by the Dock. */
const DOCK_PLAN: readonly (RealRole | 'launchpad')[] = ['files', 'launchpad', 'browser', 'mail', 'photos', 'calendar', 'notes', 'music', 'store', 'settings', 'terminal'];

const lower = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const fileName = (p: string | null | undefined) => lower(p).split(/[\\/]/).pop() ?? '';
const cleanName = (s: string) => lower(s).replace(/\s+/g, ' ');

function matches(c: Candidate, apps: readonly ExternalApp[]): ExternalApp | undefined {
  const ids = (c.aumid ?? []).map(lower);
  const names = (c.name ?? []).map(cleanName);
  const exes = (c.exe ?? []).map(lower);
  return (
    (ids.length ? apps.find((a) => a.aumid && ids.includes(lower(a.aumid))) : undefined) ??
    (names.length ? apps.find((a) => names.includes(cleanName(a.name))) : undefined) ??
    (exes.length ? apps.find((a) => a.exe && exes.includes(fileName(a.exe))) : undefined)
  );
}

/** The installed app the default browser record points to. */
export function findBrowser(apps: readonly ExternalApp[], browser: DefaultBrowser | null): ExternalApp | undefined {
  if (!browser) return;
  const id = lower(browser.aumid);
  const exe = lower(browser.exe);
  // Browsers' own web apps (PWAs) start the same program; they are never the browser.
  const real = apps.filter((a) => a.kind !== 'web');
  return (
    (id ? real.find((a) => lower(a.aumid) === id) : undefined) ??
    (exe ? real.find((a) => lower(a.exe) === exe) : undefined) ??
    (exe ? real.find((a) => a.exe && fileName(a.exe) === fileName(exe)) : undefined)
  );
}

/** The installed app that fills a role, if any. */
export function findRealApp(role: RealRole, apps: readonly ExternalApp[], browser: DefaultBrowser | null): ExternalApp | undefined {
  if (role === 'browser') return findBrowser(apps, browser);
  for (const c of ROLES[role]) {
    const hit = matches(c, apps);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * What launching a built-in app opens instead: an installed app, a fixed
 * Windows target, 'web' for the browser when no installed browser matched
 * (links still open in the default one), or null when nothing replaces it.
 */
export function replacementFor(appId: string, apps: readonly ExternalApp[], browser: DefaultBrowser | null): { app?: ExternalApp; target: string } | 'web' | null {
  const roles = REPLACED_BY[appId];
  if (!roles) return null;
  for (const role of roles) {
    const app = findRealApp(role, apps, browser);
    if (app) return { app, target: app.target };
  }
  for (const role of roles) {
    const fixed = FIXED_TARGET[role];
    if (fixed) return { target: fixed };
  }
  return appId === 'browser' ? 'web' : null;
}

/** The Windows app's default Dock for the apps installed: Dock pins, 'ext:<target>' for Windows apps. */
export function windowsDock(apps: readonly ExternalApp[], browser: DefaultBrowser | null): string[] {
  const out: string[] = [];
  for (const step of DOCK_PLAN) {
    if (step === 'launchpad') {
      out.push('launchpad');
      continue;
    }
    const app = findRealApp(step, apps, browser);
    // Mail and Calendar may be the same app (Outlook); it is pinned once.
    if (app && !out.includes(`ext:${app.target}`)) out.push(`ext:${app.target}`);
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The Dock after the app list loads: the old built-in default (a first run, or
 * someone who never changed it) becomes the Windows default; a Dock the person
 * arranged keeps its order, with each replaced built-in copy, and each pin of
 * a Start Menu shortcut the list now has as an Apps folder entry, swapped for
 * the real app in the same place. Returns null when nothing changes.
 *
 * The swap from the old default happens once, so it waits for a list from the
 * Apps folder (its entries carry app ids). A list of only Start Menu shortcuts,
 * which the main process sends when the helper fails, has no Store apps: a
 * Dock built from it would miss Photos, Store, Settings and the rest for good.
 */
export function migrateDock(pinned: readonly string[], apps: readonly ExternalApp[], browser: DefaultBrowser | null): string[] | null {
  if (sameList(pinned, DEFAULT_DOCK)) {
    if (!apps.some((a) => a.aumid)) return null;
    const next = windowsDock(apps, browser);
    return sameList(next, pinned) ? null : next;
  }
  const next: string[] = [];
  let changed = false;
  const targets = new Set(apps.map((a) => a.target));
  for (const p of pinned) {
    // Before the Apps folder list, Windows apps were Start Menu shortcuts named
    // after the file ("...\Google Chrome.lnk"); find the same app by that name.
    const old = p.startsWith('ext:') && !targets.has(p.slice(4)) ? /([^\\/]+)\.(lnk|appref-ms)$/i.exec(p) : null;
    const same = old ? apps.find((a) => cleanName(a.name) === cleanName(old[1])) : undefined;
    if (same) {
      // Already pinned (say, as the default browser): the old pin just goes.
      const key = `ext:${same.target}`;
      if (!next.includes(key) && !pinned.includes(key)) next.push(key);
      changed = true;
      continue;
    }
    const r = REPLACED_BY[p] ? replacementFor(p, apps, browser) : null;
    // Only list entries can be pinned; a copy with a fixed target only stays (hidden) as it is.
    if (r && r !== 'web' && r.app) {
      const key = `ext:${r.app.target}`;
      if (!next.includes(key) && !pinned.includes(key)) next.push(key);
      changed = true;
      continue;
    }
    next.push(p);
  }
  return changed ? next : null;
}

// ------------------------------------------------------------ live state

interface RealAppsState {
  /** The first app list (or the attempt to get it) has finished. */
  loaded: boolean;
  browser: DefaultBrowser | null;
}

export const useRealApps = create<RealAppsState>()(() => ({ loaded: false, browser: null }));

const apps = () => useSystem.getState().externalApps;
let memo: { apps: readonly ExternalApp[]; browser: DefaultBrowser | null; answers: Map<string, boolean> } | null = null;

/**
 * Whether a built-in app is replaced right now. Until the app list arrives,
 * every replaceable copy counts as replaced, so the built-in ones do not show
 * for a moment and then vanish; if the list has no equivalent, they come back.
 */
export function isReplaced(appId: string): boolean {
  // A built-in copy holding the person's own notes, events, reminders or alarms stays (see ownData.ts).
  if (!isWindowsApp || !REPLACED_BY[appId] || hasOwnData(appId)) return false;
  const { loaded, browser } = useRealApps.getState();
  if (!loaded) return true;
  // Asked for every tile the Dock and Launchpad draw; the answer only changes with the list.
  const list = apps();
  if (!memo || memo.apps !== list || memo.browser !== browser) memo = { apps: list, browser, answers: new Map() };
  let answer = memo.answers.get(appId);
  if (answer === undefined) {
    answer = replacementFor(appId, list, browser) !== null;
    memo.answers.set(appId, answer);
  }
  return answer;
}

/** The installed app for a role, in the live list. */
export function realAppFor(role: RealRole): ExternalApp | undefined {
  return findRealApp(role, apps(), useRealApps.getState().browser);
}

/** Opens the real app for a role (e.g. Windows Settings for the Mac's "System Settings…"). */
export function openRealRole(role: RealRole) {
  const bridge = native;
  if (!bridge) return;
  const listed = realAppFor(role)?.target;
  const fixed = FIXED_TARGET[role];
  const first = listed ?? fixed;
  if (!first) return;
  launchApp(first)
    // Windows Settings and File Explorer can always be reached through their fixed targets.
    .catch((err: Error) => (fixed && fixed !== first ? launchApp(fixed) : Promise.reject(err)))
    .catch((err: Error) => sys().notify({ appId: 'settings', title: 'The application couldn’t be opened', body: err.message }));
}

export function setDefaultBrowser(browser: DefaultBrowser | null) {
  if (JSON.stringify(browser) !== JSON.stringify(useRealApps.getState().browser)) useRealApps.setState({ browser });
}

/** Called each time the app list arrives (or failed to). */
export function appsLoaded() {
  useRealApps.setState({ loaded: true });
  applyWindowsDock();
}

/** Puts the Windows Dock in place (see migrateDock); also after the settings are reset. */
export function applyWindowsDock() {
  if (!isWindowsApp || !useRealApps.getState().loaded || !apps().length) return;
  const s = settings();
  const next = migrateDock(s.dockPinned, apps(), useRealApps.getState().browser);
  if (next) s.set({ dockPinned: next });
}

function whenLoaded(timeout = 25_000): Promise<void> {
  if (useRealApps.getState().loaded) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      off();
      resolve();
    };
    const t = setTimeout(done, timeout);
    const off = useRealApps.subscribe((s) => s.loaded && done());
  });
}

const TRASH = '/.Trash';
const APPLICATIONS = '/Applications';
let builtIn = false;

/** A file, folder or web link to open, which Windows hands to the person's default app for it. */
function hasDocument(props?: Record<string, unknown>): boolean {
  if (!props) return false;
  const { path, select, url } = props;
  return (typeof path === 'string' && !!path) || (typeof select === 'string' && !!select) || (typeof url === 'string' && /^(https?|mailto):/i.test(url));
}

/** Opens the real app that replaces a built-in one, with the file, folder or link it was asked to open. */
async function openReal(appId: string, props: Record<string, unknown>) {
  const bridge = native!;
  const { path, select, url } = props as { path?: unknown; select?: unknown; url?: unknown };
  try {
    // A file or folder goes to Windows, which opens it in the person's default app.
    if (typeof select === 'string' && select) return await bridge.shell.showInExplorer(select);
    if (typeof url === 'string' && /^(https?|mailto):/i.test(url)) return await bridge.shell.openExternal(url);
    if (typeof path === 'string' && path) {
      if (path === TRASH) return await bridge.shell.openRecycleBin();
      if (path === APPLICATIONS) return void (await bridge.apps.launch('shell:AppsFolder'));
      const err = await bridge.shell.openPath(path);
      if (err) throw new Error(err);
      return;
    }
    await whenLoaded();
    const r = replacementFor(appId, apps(), useRealApps.getState().browser);
    if (r === 'web') return await bridge.shell.openExternal('https://www.google.com');
    if (!r) {
      // Nothing installed replaces it after all: open YourMac's own copy.
      builtIn = true;
      try {
        sys().launch(appId, props);
      } finally {
        builtIn = false;
      }
      return;
    }
    // Its Dock tile bounces until the app's first window appears.
    await launchApp(r.target);
  } catch (err) {
    sys().notify({ appId, title: 'The application couldn’t be opened', body: String((err as Error)?.message ?? err) });
  }
}

// Installed at load, before anything renders, so the first Dock and app
// switcher already leave out the replaced copies.
if (isWindowsApp && native) {
  setLaunchRedirect({
    // A document for a replaceable app goes to Windows even when YourMac's
    // copy stays (no Photos installed, say): Windows knows the default app.
    replaces: (appId, props) => !builtIn && (isReplaced(appId) || (!!REPLACED_BY[appId] && hasDocument(props))),
    open: (appId, props) => void openReal(appId, props),
  });
}
