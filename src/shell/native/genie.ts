/**
 * The Genie (or Scale) effect for real windows in shell mode: other apps'
 * windows (Chrome, Word, File Explorer...) and YourMac's own native windows.
 *
 * The native helper plays it with a picture of the window, and while it does
 * Windows' own minimize animation is off (the helper records the original
 * setting first and puts it back on every way out, see native/helper). This
 * module tells the helper which effect to use and where a window minimized
 * outside YourMac goes (its app's Dock tile, or the tile it will get), keeps
 * that up to date as the Dock changes, and keeps the picture of each window
 * minimized from YourMac for its Dock tile.
 *
 * All rects here are screen DIPs at the Dock's rest position; electron/desktop.cjs
 * converts them to the physical pixels the helper works in.
 */
import { create } from 'zustand';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { useSystem } from '../../system/store';
import type { Rect } from '../../system/types';
import { newAppTileRect, newWindowTileRect, onDockChanged } from '../dockLayout';
import { useDisplays } from './displays';
import { appTileOf, useExternal } from './external';

export type GenieEffect = 'genie' | 'scale' | 'off';

/** The helper's contract (native/helper/src/protocol.rs): "genie.done" / "genie.failed" event data. */
export interface GenieEvent {
  hwnd: number;
  kind: 'minimize' | 'restore';
  source?: 'yourmac' | 'external';
  effect?: 'genie' | 'scale';
  frames?: number;
  ms?: number;
  snapshot?: string;
  error?: string;
  /** Added by electron/desktop.cjs when the window is one of YourMac's own ('win:<id>'). */
  window?: string;
}

interface MiniShots {
  /** Pictures of other apps' windows as they looked just before YourMac minimized them. */
  byHwnd: Record<number, string>;
  /** The same for YourMac's own windows (shell mode), by window id. */
  byWindow: Record<string, string>;
}

export const useMiniShots = create<MiniShots>()(() => ({ byHwnd: {}, byWindow: {} }));

/** The effect the person chose; "off" when they asked for reduced motion. */
export function genieEffect(): GenieEffect {
  const s = useSettings.getState();
  return s.reduceMotion ? 'off' : s.minimizeEffect;
}

/** The same lengths as the Genie and Scale of YourMac's own windows in classic mode (src/shell/motion.ts). */
export const genieDuration = (effect: GenieEffect) => (effect === 'scale' ? 320 : 560);

const round = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) });

/** The "genie.configure" arguments for the current settings, Dock and windows. */
export function genieConfig(): Record<string, unknown> {
  const s = useSettings.getState();
  const effect = genieEffect();
  const cfg: Record<string, unknown> = { effect, side: s.dockPosition };
  if (effect === 'off') return cfg;
  cfg.durationMs = genieDuration(effect);
  // Every configure is a full snapshot of the destinations: `fallback` is null
  // and `targets` empty when there are none, so the helper never keeps old ones
  // (say, app tiles after "Minimize windows into application icon" is turned off).
  // Where a window minimized outside YourMac (its own button, Win+Down) goes when
  // it has no target of its own: the tile a newly minimized window gets.
  const fallback = s.minimizeToAppIcon ? newAppTileRect() : newWindowTileRect();
  cfg.fallback = fallback ? round(fallback) : null;
  const targets: Record<string, Rect> = {};
  if (s.minimizeToAppIcon) {
    for (const w of Object.values(useExternal.getState().windows)) {
      const r = appTileOf(w);
      if (r) targets[String(w.hwnd)] = round(r);
    }
  }
  cfg.targets = targets;
  return cfg;
}

// ------------------------------------------------------------ debug log

interface DebugHost {
  genieLog?: (GenieEvent & { type: 'done' | 'failed' })[];
}

/** For the Windows end-to-end test: the last 20 Genie results, newest last (dev server only). */
function record(type: 'done' | 'failed', data: GenieEvent) {
  const dbg = (window as unknown as { __yourmacDebug?: DebugHost }).__yourmacDebug;
  if (!dbg) return;
  const log = (dbg.genieLog ??= []);
  log.push({ ...data, type });
  if (log.length > 20) log.splice(0, log.length - 20);
}

// ------------------------------------------------------------ pictures for the Dock

const isPng = (s: unknown): s is string => typeof s === 'string' && s.startsWith('data:image/png;base64,') && s.length < 4_000_000;

/**
 * Keeps the picture only while its window is still minimized: genie.done comes
 * at the end of the animation, and a window brought back in the meantime (the
 * switcher, Cmd+Tab) would otherwise keep an old picture that nothing removes.
 */
function keepShot(d: GenieEvent) {
  if (d.kind !== 'minimize' || !isPng(d.snapshot)) return;
  const st = useMiniShots.getState();
  const id = typeof d.window === 'string' && d.window.startsWith('win:') ? d.window.slice(4) : null;
  if (id) {
    const w = useSystem.getState().windows[id];
    if (w && (w.phase === 'minimized' || w.phase === 'minimizing')) useMiniShots.setState({ byWindow: { ...st.byWindow, [id]: d.snapshot } });
  } else if (typeof d.hwnd === 'number' && useExternal.getState().windows[d.hwnd]?.minimized) {
    useMiniShots.setState({ byHwnd: { ...st.byHwnd, [d.hwnd]: d.snapshot } });
  }
}

/** A picture goes when its window is restored, comes to the front, or goes away. */
function dropStaleShots(): () => void {
  const offExt = useExternal.subscribe((s, p) => {
    const shots = useMiniShots.getState().byHwnd;
    const keys = Object.keys(shots);
    if (!keys.length || (s.windows === p.windows && s.front === p.front)) return;
    let next: Record<number, string> | null = null;
    for (const k of keys) {
      const h = Number(k);
      const w = s.windows[h];
      // Changes only (minimized -> restored, or newly in front), not every update.
      const restored = !!w && !w.minimized && (!!p.windows[h]?.minimized || (s.front === h && p.front !== h));
      if (!w || restored) {
        next ??= { ...shots };
        delete next[h];
      }
    }
    if (next) useMiniShots.setState({ byHwnd: next });
  });
  const offSys = useSystem.subscribe((s, p) => {
    const shots = useMiniShots.getState().byWindow;
    const keys = Object.keys(shots);
    if (!keys.length || s.windows === p.windows) return;
    let next: Record<string, string> | null = null;
    for (const id of keys) {
      const w = s.windows[id];
      const was = p.windows[id];
      const restored = !!w && (w.phase === 'restoring' || w.phase === 'open') && !!was && (was.phase === 'minimized' || was.phase === 'minimizing');
      if (!w || w.phase === 'closing' || restored) {
        next ??= { ...shots };
        delete next[id];
      }
    }
    if (next) useMiniShots.setState({ byWindow: next });
  });
  return () => {
    offExt();
    offSys();
  };
}

// ------------------------------------------------------------ keeping the helper up to date

/** Shell mode with the helper. Returns the function that stops it. */
export function startGenie(): () => void {
  const desktop = native!.desktop!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = '';
  let live = true;

  const send = (force = false) => {
    clearTimeout(timer);
    timer = undefined;
    if (!live) return;
    const cfg = genieConfig();
    const sig = JSON.stringify(cfg);
    if (!force && sig === last) return;
    last = sig;
    desktop
      .helper('genie.configure', cfg)
      .then((r) => {
        if (import.meta.env.DEV) console.info(`[genie] ${JSON.stringify(cfg)} -> ${JSON.stringify(r)}`);
      })
      .catch((err: Error) => {
        // Try again with the next change (or the next helper start).
        last = '';
        console.warn(`[genie] configure: ${err.message}`);
      });
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => send(), 150);
  };

  const offs: (() => void)[] = [];
  offs.push(
    useSettings.subscribe((s, p) => {
      if (
        s.minimizeEffect !== p.minimizeEffect ||
        s.minimizeToAppIcon !== p.minimizeToAppIcon ||
        s.reduceMotion !== p.reduceMotion ||
        s.dockPosition !== p.dockPosition ||
        s.dockSize !== p.dockSize
      )
        soon();
    }),
  );
  offs.push(onDockChanged(soon));
  // Targets follow the windows (and which installed app each belongs to); the
  // signature check keeps title changes from reaching the helper.
  offs.push(useExternal.subscribe((s, p) => s.windows !== p.windows && soon()));
  offs.push(useSystem.subscribe((s, p) => s.externalApps !== p.externalApps && soon()));
  offs.push(useDisplays.subscribe((s, p) => s.displays !== p.displays && soon()));
  offs.push(dropStaleShots());
  offs.push(
    desktop.onEvent((evt) => {
      if (evt.type === 'helper-restarted') send(true);
      if (evt.type !== 'helper') return;
      if (evt.event === 'genie.done') {
        const d = evt.data as GenieEvent;
        record('done', d);
        keepShot(d);
      } else if (evt.event === 'genie.failed') {
        const d = evt.data as GenieEvent;
        record('failed', d);
        console.warn(`[genie] ${d.kind} of ${d.hwnd} not animated: ${d.error ?? 'unknown error'}`);
      }
    }),
  );
  send(true);

  return () => {
    live = false;
    clearTimeout(timer);
    offs.forEach((f) => f());
    useMiniShots.setState({ byHwnd: {}, byWindow: {} });
    // Windows' own animation back now; the helper also does it when it exits.
    desktop.helper('genie.configure', { effect: 'off' }).catch(() => undefined);
  };
}
