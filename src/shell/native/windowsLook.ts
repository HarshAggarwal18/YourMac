/**
 * The look of other apps' windows in shell mode, and the Windows settings that
 * go with it (System Settings › Desktop & Dock › Windows apps):
 *
 *   chrome.configure  Mac traffic lights over each app's own caption buttons,
 *                     rounded corners and a thin border matching Light/Dark
 *   tweaks.apply      Windows' light/dark mode, the Snap pop-up and snap bar,
 *                     Shake, accent-coloured title bars
 *   tweaks.restore    puts back the ones that were switched off
 *
 * The helper records every original value before it changes it and undoes
 * all of it when YourMac quits, by the emergency exit, and after a crash
 * (native/helper). This module only says what is wanted, at start, after the
 * helper restarts (it has undone everything by then) and on every change.
 */
import { create } from 'zustand';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { chromeConfig, desiredTweaks, settingOfTweak, tweakChanges, TWEAK_NAMES, type TweakName, type TweakValues } from '../../system/windowsLook';
import { trafficLightsAllowed } from '../../system/deepTheme';
import { refreshDeepTheme, useDeepTheme } from './deepTheme';

type LookSetting = NonNullable<ReturnType<typeof settingOfTweak>>;

interface WindowsLookState {
  /** How many apps' windows have traffic lights, as the helper last said (null before it has). */
  overlays: number | null;
  /** Windows apps settings that Windows may only pick up at the next sign-in (the helper's restartExplorerNeededFor). */
  needsSignIn: LookSetting[];
}

export const useWindowsLook = create<WindowsLookState>()(() => ({ overlays: null, needsSignIn: [] }));

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

/** YourMac's Light or Dark as shown now: Auto follows Windows. */
function resolvedAppearance(): 'light' | 'dark' {
  const a = useSettings.getState().appearance;
  if (a === 'light' || a === 'dark') return a;
  return darkQuery().matches ? 'dark' : 'light';
}

function noteSignIn(names: unknown, restored: TweakName[]) {
  const st = useWindowsLook.getState();
  let next = st.needsSignIn.filter((k) => !restored.some((n) => settingOfTweak(n) === k));
  if (Array.isArray(names)) {
    for (const n of names) {
      const k = settingOfTweak(String(n));
      if (k && !next.includes(k)) next = [...next, k];
    }
  }
  if (next.length !== st.needsSignIn.length || next.some((k, i) => k !== st.needsSignIn[i])) useWindowsLook.setState({ needsSignIn: next });
}

/**
 * Once, for people who turned on shell mode before these settings existed: the
 * consent screen they agreed to did not list them (settings.ts,
 * migrateSettings). So nothing changes for them: the four settings start off,
 * and a note offers them. Runs before anything is sent.
 */
function introduceOnce() {
  if (!useSettings.getState().windowsLookNotice) return;
  useSettings.getState().set({ windowsLookNotice: false, windowButtons: false, windowBorders: false, matchWindowsAppearance: false, windowsSnapTweaks: false });
  sys().notify({
    appId: 'settings',
    title: 'New: Windows apps can look like a Mac',
    body: 'Mac window buttons, rounded corners and a thin border instead of accent-coloured title bars, Windows light/dark following YourMac, and no Snap pop-up or Shake. They stay off until you turn them on in System Settings › Desktop & Dock, and all of it is undone when YourMac quits.',
    action: () => sys().launch('settings', { pane: 'desktop' }),
  });
}

/** Tweak names the helper reported in `failed` (it answers with a result, not an error). */
function failedNames(r: unknown): TweakName[] {
  const f = r && typeof r === 'object' ? (r as { failed?: unknown }).failed : undefined;
  return f && typeof f === 'object' ? (Object.keys(f).filter((n) => (TWEAK_NAMES as string[]).includes(n)) as TweakName[]) : [];
}

/** 2 s, 4 s, 8 s ... at most a minute, for the nth failure in a row; null after 6. */
const backoff = (failures: number) => (failures > 6 ? null : Math.min(60_000, 2000 * 2 ** (failures - 1)));

/** Shell mode with the helper. Returns the function that stops it. */
export function startWindowsLook(): () => void {
  const desktop = native!.desktop!;
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Upgraders: their four settings go off before anything is sent.
  introduceOnce();

  // ---- chrome.configure: a full description each time, sent when it changes,
  // and again with a back-off after a failure.
  let chromeSent = '';
  let chromeFailures = 0;
  let chromeRetry: ReturnType<typeof setTimeout> | undefined;
  const sendChrome = (force = false) => {
    if (!live) return;
    const cfg = chromeConfig(useSettings.getState(), resolvedAppearance());
    // C1: the person's own Windhawk caption-buttons customizer draws the buttons.
    if (!trafficLightsAllowed(useDeepTheme.getState().status)) cfg.trafficLights = false;
    const sig = JSON.stringify(cfg);
    if (!force && sig === chromeSent) return;
    chromeSent = sig;
    clearTimeout(chromeRetry);
    desktop
      .helper('chrome.configure', { ...cfg })
      .then((r: { overlays?: unknown } | null) => {
        chromeFailures = 0;
        if (import.meta.env.DEV) console.info(`[windows look] ${sig} -> ${JSON.stringify(r)}`);
        useWindowsLook.setState({ overlays: typeof r?.overlays === 'number' ? r.overlays : null });
      })
      .catch((err: Error) => {
        console.warn(`[windows look] chrome.configure: ${err.message}`);
        if (chromeSent !== sig) return; // a newer one is on its way
        chromeSent = '';
        const wait = backoff(++chromeFailures);
        if (live && wait !== null) chromeRetry = setTimeout(() => sendChrome(), wait);
      });
  };

  // ---- tweaks: only differences, one request at a time, so each one is worked
  // out from what the helper has confirmed. `gen` changes when the helper
  // restarts: an answer from the old one no longer says anything.
  let tweaksSent: TweakValues | null = null;
  /**
   * Tweaks the person changed in Windows while YourMac ran, found after a
   * helper restart (the restore left them alone: tweaks.status keptByPerson),
   * with the value YourMac wanted then. Not written again until the YourMac
   * setting behind them asks for something else.
   */
  const held: TweakValues = {};
  let gen = 0;
  let running = false;
  let again = false;
  /** While a restarted helper is asked what the person kept. */
  let paused = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const wanted = (): TweakValues => {
    const want = desiredTweaks(useSettings.getState());
    for (const name of TWEAK_NAMES) {
      if (held[name] === undefined) continue;
      if (want[name] === held[name]) delete want[name];
      else delete held[name]; // a new choice in YourMac: it applies again
    }
    return want;
  };
  const syncTweaks = async () => {
    if (running || paused) {
      again = true;
      return;
    }
    running = true;
    clearTimeout(retry);
    let failed = false;
    try {
      do {
        again = false;
        const g = gen;
        const { apply, restore } = tweakChanges(tweaksSent, wanted());
        if (restore.length) {
          const r = await desktop.helper('tweaks.restore', { names: restore });
          if (g !== gen) {
            again = true;
            continue;
          }
          // Ones Windows refused stay recorded in the helper: tried again later.
          const notDone = failedNames(r);
          const done = restore.filter((n) => !notDone.includes(n));
          const left: TweakValues = { ...tweaksSent };
          for (const n of done) delete left[n];
          tweaksSent = left;
          noteSignIn(null, done);
          if (notDone.length) failed = true;
        }
        if (Object.keys(apply).length) {
          const r = (await desktop.helper('tweaks.apply', { ...apply })) as { restartExplorerNeededFor?: unknown } | null;
          if (g !== gen) {
            again = true;
            continue;
          }
          // Only what the helper did counts as sent; a failed one is tried again.
          const notDone = failedNames(r);
          const done: TweakValues = { ...apply };
          for (const n of notDone) delete done[n];
          tweaksSent = { ...tweaksSent, ...done };
          noteSignIn(r?.restartExplorerNeededFor, []);
          if (notDone.length) failed = true;
          if (import.meta.env.DEV || notDone.length) console.info(`[windows look] tweaks ${JSON.stringify(apply)} -> ${JSON.stringify(r)}`);
        } else if (tweaksSent === null) tweaksSent = {};
      } while (again && live && !paused);
    } catch (err) {
      // Left as last confirmed: the retry works out the difference again.
      failed = true;
      console.warn(`[windows look] tweaks: ${(err as Error).message}`);
    } finally {
      running = false;
    }
    if (!live) return;
    if (failed) {
      // Also picks up a change made while the failed request was on its way.
      const wait = backoff(++failures);
      if (wait !== null) retry = setTimeout(() => void syncTweaks(), wait);
    } else {
      failures = 0;
      if (again && !paused) void syncTweaks();
    }
  };

  const sendAll = (force = false) => {
    clearTimeout(timer);
    timer = undefined;
    if (!live) return;
    sendChrome(force);
    void syncTweaks();
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => sendAll(), 150);
  };

  const offs: (() => void)[] = [];
  offs.push(
    useSettings.subscribe((s, p) => {
      if (
        s.windowButtons !== p.windowButtons ||
        s.windowBorders !== p.windowBorders ||
        s.matchWindowsAppearance !== p.matchWindowsAppearance ||
        s.windowsSnapTweaks !== p.windowsSnapTweaks ||
        s.appearance !== p.appearance
      )
        soon();
    }),
  );
  offs.push(
    useDeepTheme.subscribe((d, p) => {
      if (trafficLightsAllowed(d.status) !== trafficLightsAllowed(p.status)) soon();
    }),
  );
  void refreshDeepTheme();
  // In Auto, the border colour follows Windows' own light/dark.
  const media = darkQuery();
  media.addEventListener('change', soon);
  offs.push(() => media.removeEventListener('change', soon));
  offs.push(
    desktop.onEvent((evt) => {
      if (evt.type !== 'helper-restarted') return;
      // The old helper (or its watchdog) has put everything back: start over,
      // except for what the person changed in Windows meanwhile.
      gen++;
      const before = tweaksSent;
      tweaksSent = null;
      paused = true;
      failures = 0;
      chromeFailures = 0;
      clearTimeout(timer);
      sendChrome(true);
      desktop
        .helper('tweaks.status')
        .then((st: { keptByPerson?: unknown } | null) => {
          const kept = Array.isArray(st?.keptByPerson) ? (st.keptByPerson as unknown[]) : [];
          for (const n of TWEAK_NAMES) {
            if (kept.includes(n) && before && before[n] !== undefined) (held as Record<TweakName, unknown>)[n] = before[n];
          }
        })
        .catch(() => undefined)
        .finally(() => {
          paused = false;
          void syncTweaks();
        });
    }),
  );
  sendAll(true);

  return () => {
    live = false;
    clearTimeout(timer);
    clearTimeout(retry);
    clearTimeout(chromeRetry);
    offs.forEach((f) => f());
    // The helper also does this when it exits.
    desktop.helper('chrome.configure', { trafficLights: false, border: 'default', appearance: resolvedAppearance() }).catch(() => undefined);
    desktop.helper('tweaks.restore', {}).catch(() => undefined);
  };
}
