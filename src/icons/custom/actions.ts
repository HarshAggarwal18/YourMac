/**
 * What a person can do with an app's icon: Get Info, Change Icon…, paste a
 * picture, Use Default Icon. Used by the Dock and Launchpad menus, the desktop
 * and the Get Info window (src/apps/info).
 */
import { appFor } from '../../apps/registry';
import { sys } from '../../system/store';
import type { MenuItem } from '../../system/types';
import { importFile, importPath, pasteImage, pickImage, setOverride } from './backend';
import { iconSource, overrideKeyOf } from './resolve';
import { currentContext, iconsState } from './store';
import { primaryKey, subjectKeys, type IconSubject } from './subject';
import type { ImportedIcon } from './types';

/** The app's name as a person reads it. */
export function subjectName(s: IconSubject): string {
  if (s.kind === 'builtin') return s.name ?? appFor(s.appId)?.name ?? s.appId;
  return s.name;
}

const failed = (title: string) => (err: unknown) =>
  sys().showAlert({ appId: 'settings', title, message: err instanceof Error ? err.message : String(err), buttons: [{ label: 'OK', primary: true }] });

/** Shows a "may look blurry" note once the icon is set. */
function noteWarning(icon: ImportedIcon) {
  if (icon.warning) sys().notify({ appId: 'settings', title: 'Icon changed', body: icon.warning });
}

/** Saves an imported picture as the app's icon. */
export async function applyIcon(subject: IconSubject, icon: ImportedIcon | null): Promise<boolean> {
  if (!icon) return false;
  const key = primaryKey(subject);
  if (!key) throw new Error('This app can’t have a custom icon.');
  // Saved under one key only: clear any other key that would win first.
  for (const k of subjectKeys(subject)) if (k !== key && iconsState().snap.overrides[k]) await setOverride(k, null);
  await setOverride(key, icon.h, subjectName(subject));
  noteWarning(icon);
  return true;
}

export const canCustomize = (s: IconSubject) => !!primaryKey(s) && !iconsState().snap.readOnly;

/** "Change Icon…": choose a picture file. */
export function changeIcon(subject: IconSubject, doc?: Document) {
  if (sys().overlay === 'launchpad') sys().setOverlay(null);
  void pickImage(doc)
    .then((icon) => applyIcon(subject, icon))
    .catch(failed('The icon couldn’t be changed'));
}

/** Paste a picture from the clipboard as the icon. */
export function pasteIcon(subject: IconSubject, file?: File | null) {
  const get = file ? importFile(file) : pasteImage();
  void get
    .then((icon) => {
      if (!icon) throw new Error('There’s no picture on the clipboard. Copy a picture first.');
      return applyIcon(subject, icon);
    })
    .catch(failed('The icon couldn’t be pasted'));
}

/** A picture dropped on the icon: a file from File Explorer, or a YourMac path from Finder. */
export function dropIcon(subject: IconSubject, drop: { file?: File | null; path?: string | null }) {
  const get = drop.file ? importFile(drop.file) : drop.path ? importPath(drop.path) : Promise.resolve(null);
  void get.then((icon) => applyIcon(subject, icon)).catch(failed('That picture can’t be used as an icon'));
}

/**
 * "Use Default Icon": your own icon goes; if the icon came from a pack, the
 * app's own icon is used from now on (packs are ignored for it).
 */
export function restoreDefaultIcon(subject: IconSubject) {
  const snap = iconsState().snap;
  const src = iconSource(subject, snap, currentContext());
  const run = async () => {
    if (src.kind === 'custom') {
      for (const k of subjectKeys(subject)) if (snap.overrides[k]) await setOverride(k, null);
    } else if (src.kind === 'pack') {
      const key = primaryKey(subject);
      if (key) await setOverride(key, 'default', subjectName(subject));
    }
  };
  void run().catch(failed('The icon couldn’t be changed'));
}

/** Undoes "Use Default Icon" over a pack icon: the pack's icon shows again. */
export function restorePackIcon(subject: IconSubject) {
  const key = overrideKeyOf(subject, iconsState().snap);
  if (key) void setOverride(key, null).catch(failed('The icon couldn’t be changed'));
}

/** Opens (or brings forward) the Get Info window for an app. */
export function openInfo(subject: IconSubject) {
  const s = sys();
  if (s.overlay === 'launchpad') s.setOverlay(null);
  const key = primaryKey(subject) ?? subjectName(subject);
  const open = Object.values(s.windows).find((w) => w.appId === 'info' && w.props.key === key && w.phase !== 'closing');
  if (open) {
    if (open.phase === 'minimized') s.restore(open.id);
    s.focus(open.id);
    return;
  }
  s.openWindow('info', { subject, key });
}

/** Get Info, Change Icon… and (when the app has a custom or pack icon) Use Default Icon. */
export function iconMenuItems(subject: IconSubject | null): MenuItem[] {
  if (!subject || !primaryKey(subject)) return [];
  const items: MenuItem[] = [{ label: 'Get Info', action: () => openInfo(subject) }];
  if (canCustomize(subject)) {
    items.push({ label: 'Change Icon…', action: () => changeIcon(subject) });
    const src = iconSource(subject, iconsState().snap, currentContext());
    if (src.kind === 'custom' || src.kind === 'pack') items.push({ label: 'Use Default Icon', action: () => restoreDefaultIcon(subject) });
  }
  return items;
}
