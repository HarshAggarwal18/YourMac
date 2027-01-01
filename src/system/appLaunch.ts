/**
 * Starting an installed Windows app (Dock, Launchpad, Spotlight, Finder, the
 * real apps that replace built-in ones). Like a Mac, the app's Dock tile
 * bounces while it starts: until its first window appears, the launch fails,
 * or 10 seconds pass. An app that is already running is only brought forward
 * by Windows, so it does not bounce.
 *
 * Whether a window appeared is only known where YourMac tracks other apps'
 * windows (shell mode with the helper, see src/shell/native/external.ts, which
 * calls launchSettled). Elsewhere the tile bounces twice, as built-in apps do.
 */
import { create } from 'zustand';
import { native } from './native';
import { useSystem } from './store';

const TRACKED_MS = 10_000;
const UNTRACKED_MS = 1_300;

interface LaunchState {
  /** Installed app targets being started, with when they were started. */
  launching: Record<string, number>;
}

export const useAppLaunch = create<LaunchState>()(() => ({ launching: {} }));

interface Watcher {
  /** Whether the installed app has a window open now. */
  running(target: string): boolean;
}
let watcher: Watcher | null = null;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Set by the window tracker while it runs (null when it stops). */
export function setLaunchWatcher(w: Watcher | null) {
  watcher = w;
}

/** The app's first window appeared (or the launch failed): stop bouncing. */
export function launchSettled(target: string) {
  clearTimeout(timers.get(target));
  timers.delete(target);
  const { launching } = useAppLaunch.getState();
  if (!(target in launching)) return;
  const { [target]: _done, ...rest } = launching;
  useAppLaunch.setState({ launching: rest });
}

export function isLaunching(target: string): boolean {
  return target in useAppLaunch.getState().launching;
}

/**
 * Starts an app target (see native.apps.launch). Rejects with a readable
 * error if Windows could not start it; callers decide how to tell the person.
 */
export async function launchApp(target: string): Promise<void> {
  const bridge = native;
  if (!bridge) throw new Error('Windows apps can only be opened in the desktop app.');
  const listed = useSystem.getState().externalApps.some((a) => a.target === target);
  if (listed && !watcher?.running(target)) {
    clearTimeout(timers.get(target));
    useAppLaunch.setState((s) => ({ launching: { ...s.launching, [target]: Date.now() } }));
    timers.set(
      target,
      setTimeout(() => launchSettled(target), watcher ? TRACKED_MS : UNTRACKED_MS),
    );
  }
  try {
    await bridge.apps.launch(target);
  } catch (err) {
    launchSettled(target);
    throw err;
  }
}
