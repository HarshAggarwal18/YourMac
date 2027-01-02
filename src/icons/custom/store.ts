/**
 * The custom icon state every icon reads: your own icons and the installed
 * icon packs (a snapshot from electron/icons.cjs, or from IndexedDB in the
 * browser build), plus the hooks that pick an app's picture
 * (src/icons/custom/resolve.ts).
 *
 * In the desktop app the first snapshot is read synchronously when the page
 * starts, so custom icons show from the first frame; changes arrive through
 * icons.onChanged. Shell-mode windows share one page realm, so one store.
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { appFor } from '../../apps/registry';
import { native, type DefaultBrowser, type ExternalApp } from '../../system/native';
import { REPLACED_BY, replacementFor, useRealApps } from '../../system/realApps';
import { useSettings } from '../../system/settings';
import { useSystem } from '../../system/store';
import { EMPTY_SNAPSHOT, iconSource, resolveIcon, type IconSource, type ResolveContext, type ResolvedIcon } from './resolve';
import { subjectId, type IconSubject } from './subject';
import type { IconsSnapshot } from './types';

interface IconsState {
  snap: IconsSnapshot;
  /** The browser build keeps icons as blobs: sha1 -> blob: URL. */
  blobUrls: Record<string, string>;
  /** Bumped when a picture behind an unchanged URL may have changed (cache busting). */
  rev: number;
  set(patch: Partial<Omit<IconsState, 'set'>>): void;
}

function initialSnapshot(): IconsSnapshot {
  try {
    const s = native?.icons?.initial();
    if (s && s.version === 1 && s.overrides && Array.isArray(s.packs)) return s;
  } catch {
    /* fall through */
  }
  return EMPTY_SNAPSHOT;
}

export const useIcons = create<IconsState>()((set) => ({
  snap: initialSnapshot(),
  blobUrls: {},
  rev: 0,
  set: (patch) => set(patch),
}));

export const iconsState = () => useIcons.getState();

/** Takes a new snapshot from the main process (or the browser backend). */
export function setSnapshot(snap: IconsSnapshot) {
  if (!snap || snap.version !== 1) return;
  useIcons.getState().set({ snap, rev: useIcons.getState().rev + 1 });
}

if (native?.icons) native.icons.onChanged((snap) => setSnapshot(snap));

// ------------------------------------------------------------------ roles

let roleMemo: { apps: readonly ExternalApp[]; browser: DefaultBrowser | null; map: Map<string, string[]> } | null = null;

/** The YourMac app ids each installed app stands in for ("finder" for File Explorer), by launch target. */
function roleMap(apps: readonly ExternalApp[], browser: DefaultBrowser | null): Map<string, string[]> {
  if (roleMemo && roleMemo.apps === apps && roleMemo.browser === browser) return roleMemo.map;
  const map = new Map<string, string[]>();
  for (const id of Object.keys(REPLACED_BY)) {
    const r = replacementFor(id, apps, browser);
    const target = r && r !== 'web' ? r.app?.target : undefined;
    if (!target) continue;
    const key = target.toLowerCase();
    map.set(key, [...(map.get(key) ?? []), id]);
  }
  roleMemo = { apps, browser, map };
  return map;
}

function contextFor(apps: readonly ExternalApp[] | null, browser: DefaultBrowser | null, look: ResolveContext['look'], followLook: boolean, blobUrls: Record<string, string>): ResolveContext {
  return {
    look,
    followLook,
    roleIds: (target) => (target && apps ? (roleMap(apps, browser).get(target.toLowerCase()) ?? []) : []),
    builtinName: (id) => appFor(id)?.name,
    customUrl: native?.icons ? undefined : (h) => blobUrls[h] ?? null,
  };
}

/** The resolve context right now (outside React). */
export function currentContext(): ResolveContext {
  const s = useSettings.getState();
  return contextFor(useSystem.getState().externalApps, useRealApps.getState().browser, s.iconStyle, !!s.customIconsFollowLook, useIcons.getState().blobUrls);
}

const isEmpty = (snap: IconsSnapshot) => !snap.packs.some((p) => p.enabled) && Object.keys(snap.overrides).length === 0;

// ------------------------------------------------------------------ hooks

/**
 * The picture an app shows instead of its own icon, or null. Call it in a thin
 * wrapper component (AppIcon, NativeAppIcon) so the hook order never changes.
 */
export function useIconOverride(subject: IconSubject | null, onlyPack?: string): ResolvedIcon | null {
  const snap = useIcons((s) => s.snap);
  const blobUrls = useIcons((s) => s.blobUrls);
  const look = useSettings((s) => s.iconStyle);
  const followLook = useSettings((s) => !!s.customIconsFollowLook);
  // Only Windows apps need the app list (which YourMac app each one stands in for).
  const windows = subject?.kind === 'windows';
  const apps = useSystem((s) => (windows ? s.externalApps : null));
  const browser = useRealApps((s) => (windows ? s.browser : null));
  const id = subjectId(subject);
  return useMemo(
    () => (!subject || (isEmpty(snap) && !onlyPack) ? null : resolveIcon(subject, snap, { ...contextFor(apps, browser, look, followLook, blobUrls), onlyPack })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, snap, blobUrls, look, followLook, apps, browser, onlyPack],
  );
}

/** Where an app's icon comes from (Get Info). */
export function useIconSource(subject: IconSubject): IconSource {
  const snap = useIcons((s) => s.snap);
  useIcons((s) => s.blobUrls);
  useSettings((s) => s.iconStyle);
  useSystem((s) => s.externalApps);
  const id = subjectId(subject);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => iconSource(subject, snap, currentContext()), [id, snap]);
}
