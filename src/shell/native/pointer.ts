/**
 * The mouse pointer in shell mode (System Settings › Appearance › Pointer):
 *
 *   cursors.apply    YourMac's Mac-style pointer (Graphite or Snow, original
 *                    artwork) or an imported pointer pack
 *   cursors.restore  Windows' own pointers back
 *   cursors.status   what Windows uses now; high contrast and accessibility
 *                    pointer styles, which YourMac never overrides
 *
 * The helper records Windows' own pointers before it changes anything and
 * puts them back when YourMac quits, by the emergency exit, after a crash and
 * from the uninstaller (native/helper/src/win/cursors.rs). This module only
 * says what is wanted: at start, after the helper restarts (it has put
 * Windows' pointers back by then) and on every change, with a back-off retry.
 *
 * It never fights Windows: when Windows or the person replaces YourMac's
 * pointers (Mouse settings, a theme), the helper says so (cursors.changed) and
 * one notice offers to use YourMac's again; nothing is written until then.
 */
import { create } from 'zustand';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { backoff, packOf, parseStatus, pointerChoice, pointerPacks, pointerRequest, type PointerStatus } from '../../system/pointer';

interface PointerLive {
  /** cursors.status as last asked (null before, or without the helper). */
  status: PointerStatus | null;
  /** A request is on its way. */
  busy: boolean;
  /** What the helper said about the last apply: warnings, or why it did not work. */
  warnings: string[];
  error: string | null;
  /** Windows or the person replaced YourMac's pointers: they stay until the person asks for YourMac's again. */
  yielded: boolean;
  /** startPointer is running (shell mode with the helper). */
  running: boolean;
}

export const usePointer = create<PointerLive>()(() => ({ status: null, busy: false, warnings: [], error: null, yielded: false, running: false }));

/** Asks the helper what Windows uses now. */
export async function refreshPointerStatus(): Promise<PointerStatus | null> {
  const desktop = native?.desktop;
  if (!desktop) return null;
  try {
    const st = parseStatus(await desktop.helper('cursors.status'));
    usePointer.setState({ status: st });
    return st;
  } catch {
    return null;
  }
}

/** Set while startPointer runs: "use YourMac's pointer again" from the pane or the notice. */
let reapply: (() => void) | null = null;

/** Puts the chosen pointer back after Windows replaced it (or tries again after a failure). */
export function reapplyPointer() {
  reapply?.();
}

let recheck: (() => void) | null = null;

/**
 * Asks the helper again, and applies the choice that high contrast or an
 * accessibility pointer style held back if that has ended (System Settings
 * calls it when the Pointer section opens; there is no event for the latter).
 */
export function recheckPointer() {
  if (recheck) recheck();
  else void refreshPointerStatus();
}

/**
 * Once, for people who turned on shell mode before the pointer existed: the
 * consent screen they agreed to did not list it (settings.ts, migrateSettings).
 * Nothing changes for them: Windows' pointer stays, and a note offers YourMac's.
 * Runs before anything is sent.
 */
function introduceOnce() {
  if (!useSettings.getState().pointerNotice) return;
  useSettings.getState().set({ pointerNotice: false, pointer: 'windows' });
  sys().notify({
    appId: 'settings',
    title: 'New: a Mac-style pointer',
    body: 'YourMac now has its own Mac-style mouse pointer, in Graphite or Snow, and you can add a pointer pack of your own. Your Windows pointer stays until you pick one in System Settings › Appearance, and it comes back whenever YourMac quits.',
    action: () => sys().launch('settings', { pane: 'appearance' }),
  });
}

const forcedColors = () => window.matchMedia('(forced-colors: active)');

/** Shell mode with the helper. Returns the function that stops it. */
export function startPointer(): () => void {
  const desktop = native!.desktop!;
  let live = true;
  introduceOnce();

  /** What the helper has confirmed (a signature of wanted()); '' for nothing yet. */
  let sent = '';
  /**
   * The choice YourMac had when Windows or the person replaced its pointers
   * (cursors.changed), or found after a helper restart that the restore left
   * the person's own pointers in place (cursors.status keptByPerson). Not
   * written again until the person picks something else or asks for it.
   */
  let held: string | null = null;
  /** held because high contrast or an accessibility pointer style took over: released when that ends. */
  let heldForAccessibility = false;
  let gen = 0;
  let running = false;
  let again = false;
  let paused = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wanted = () => {
    const s = useSettings.getState();
    const choice = pointerChoice(s.pointer);
    const req = pointerRequest(choice, s.pointerShadow);
    return { choice, req, sig: req ? `${req.style}|${req.shadow}` : 'windows' };
  };

  const hold = (sig: string | null, accessibility: boolean) => {
    held = sig;
    heldForAccessibility = sig !== null && accessibility;
    usePointer.setState({ yielded: sig !== null && !accessibility });
  };

  const sync = async () => {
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
        const w = wanted();
        if (held !== null) {
          if (w.sig === held) break; // Windows' (or the person's) pointers stay
          hold(null, false); // a new choice in YourMac: it applies again
        }
        if (w.sig === sent) break;
        usePointer.setState({ busy: true });
        if (!w.req) {
          const r = (await desktop.helper('cursors.restore')) as { ok?: unknown; reason?: unknown } | null;
          if (g !== gen) {
            again = true;
            continue;
          }
          if (r && r.ok === false) throw new Error(typeof r.reason === 'string' ? r.reason : 'Windows’ pointers could not be put back');
          sent = w.sig;
          usePointer.setState({ warnings: [], error: null });
        } else {
          const r = (await desktop.helper('cursors.apply', { ...w.req })) as { ok?: unknown; skipped?: unknown; reason?: unknown; warnings?: unknown } | null;
          if (g !== gen) {
            again = true;
            continue;
          }
          const warnings = Array.isArray(r?.warnings) ? r.warnings.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
          if (r?.ok === true) {
            sent = w.sig;
            usePointer.setState({ warnings, error: null });
            if (import.meta.env.DEV || warnings.length) console.info(`[pointer] ${w.sig} -> ${JSON.stringify(r)}`);
          } else if (typeof r?.skipped === 'string') {
            // High contrast or an accessibility pointer style: Windows' pointers stay, nothing to retry.
            hold(w.sig, true);
            usePointer.setState({ warnings: [], error: null });
          } else {
            throw new Error(typeof r?.reason === 'string' ? r.reason : 'the pointer could not be changed');
          }
        }
      } while (again && live && !paused);
    } catch (err) {
      failed = true;
      const message = (err as Error).message;
      usePointer.setState({ error: message });
      console.warn(`[pointer] ${message}`);
    } finally {
      running = false;
      usePointer.setState({ busy: false });
    }
    if (!live) return;
    void refreshPointerStatus();
    if (failed) {
      const wait = backoff(++failures);
      if (wait !== null) retry = setTimeout(() => void sync(), wait);
    } else {
      failures = 0;
      if (again && !paused) void sync();
    }
  };

  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), 150);
  };

  reapply = () => {
    hold(null, false);
    sent = '';
    failures = 0;
    void sync();
  };
  usePointer.setState({ running: true, yielded: false });

  /** A pack the pointer used was removed: back to YourMac's own pointer, once, with a note. */
  const checkPack = async () => {
    const id = packOf(pointerChoice(useSettings.getState().pointer));
    if (!id || !native?.packs) return;
    let list: unknown;
    try {
      list = await native.packs.list();
    } catch {
      return;
    }
    if (!live || pointerPacks(list).some((p) => p.id === id)) return;
    if (useSettings.getState().pointer !== `pack:${id}`) return;
    useSettings.getState().set({ pointer: 'graphite' });
    sys().notify({
      appId: 'settings',
      title: 'Pointer pack removed',
      body: 'The pointer pack you used is no longer installed, so YourMac’s Graphite pointer is back. You can pick another in System Settings › Appearance.',
      action: () => sys().launch('settings', { pane: 'appearance' }),
    });
  };

  const offs: (() => void)[] = [];
  offs.push(
    useSettings.subscribe((s, p) => {
      if (s.pointer !== p.pointer || s.pointerShadow !== p.pointerShadow) soon();
    }),
  );
  if (native?.packs) offs.push(native.packs.onChanged(() => void checkPack()));

  // High contrast on or off: Windows changes the pointers itself. Once it is off
  // again, the choice that high contrast held back applies.
  const media = forcedColors();
  const onContrast = () => {
    void refreshPointerStatus().then((st) => {
      if (!live || !st || st.highContrast || st.eoaActive || !heldForAccessibility) return;
      hold(null, false);
      sent = '';
      soon();
    });
  };
  recheck = onContrast;
  media.addEventListener('change', onContrast);
  offs.push(() => media.removeEventListener('change', onContrast));

  offs.push(
    desktop.onEvent((evt) => {
      if (evt.type === 'helper' && evt.event === 'cursors.changed') {
        const d = (evt.data ?? {}) as { reason?: unknown; highContrast?: unknown; eoaActive?: unknown };
        if (d.reason === 'overwritten') {
          const accessibility = d.highContrast === true || d.eoaActive === true;
          const first = held === null;
          // Whatever Windows has now stays: no second write behind the person's back.
          hold(wanted().sig, accessibility);
          sent = '';
          if (first && !accessibility) {
            sys().notify({
              appId: 'settings',
              title: 'Windows changed your pointer',
              body: 'Your mouse pointer was changed in Windows (Mouse settings or a theme), so YourMac left it as it is. Click to use YourMac’s pointer again.',
              action: () => reapplyPointer(),
            });
          }
        }
        void refreshPointerStatus();
        return;
      }
      if (evt.type !== 'helper-restarted') return;
      // The old helper (or its watchdog) has put Windows' pointers back: start
      // over, unless the person had changed them meanwhile (then theirs stay).
      gen++;
      const before = sent;
      sent = '';
      // Asked again: the helper skips once more if high contrast is still on.
      if (heldForAccessibility) hold(null, false);
      paused = true;
      failures = 0;
      clearTimeout(timer);
      desktop
        .helper('cursors.status')
        .then((raw: unknown) => {
          const st = parseStatus(raw);
          usePointer.setState({ status: st });
          if (st?.keptByPerson && before && before !== 'windows') hold(before, false);
        })
        .catch(() => undefined)
        .finally(() => {
          paused = false;
          void sync();
        });
    }),
  );

  void checkPack();
  void sync();

  return () => {
    live = false;
    reapply = null;
    recheck = null;
    clearTimeout(timer);
    clearTimeout(retry);
    offs.forEach((f) => f());
    usePointer.setState({ running: false, busy: false });
    // The helper also does this when it exits.
    desktop.helper('cursors.restore').catch(() => undefined);
  };
}
