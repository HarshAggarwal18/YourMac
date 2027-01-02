/**
 * Global shortcuts from the native helper. They work whichever app is in
 * front, because the helper sees the keys before any window does.
 *
 *   Alt+Tab (hold Alt)      app switcher, including other apps; Shift goes back
 *   Alt+`                   next window of the same app
 *   Alt+Space or Win+S      Spotlight (also the Copilot key, which sends Shift+Win+F23)
 *   Win (tap) or Ctrl+Esc   Launchpad
 *   Win+Tab                 Mission Control
 *   Win+D or Win+M          show the desktop
 *   Win+A / Win+N           Control Center / Notification Center
 *   Alt+Win+Esc             Force Quit
 *   Ctrl+Alt+Q              lock the screen (Windows' own lock screen)
 *   Alt+Shift+3 / 4 / 5     screenshots
 *   Ctrl+Alt+Shift+Backspace  emergency exit: restore Windows and quit YourMac
 *
 * Ctrl+Tab and Ctrl+Space are left to apps (browser tabs, input methods).
 */
import { setGlobalShortcuts } from '../../system/keyboard';
import { native } from '../../system/native';
import { power } from '../../system/power';
import { sys, useSystem } from '../../system/store';
import type { Overlay } from '../../system/types';
import { displayAt, setActiveDisplay } from './displays';
import { useSwitcher } from './switcher';

const desktop = () => native!.desktop!;

/** Overlays open on the display under the pointer, like a Mac's active screen. */
async function toPointerDisplay() {
  try {
    const p = await desktop().cursor();
    setActiveDisplay(displayAt(p.x, p.y)?.id);
  } catch {
    /* keep the current one */
  }
}

async function toggle(o: Overlay) {
  const s = sys();
  if (s.phase !== 'desktop') return;
  if (s.overlay !== o) await toPointerDisplay();
  useSystem.getState().toggleOverlay(o);
}

let screenshot: ((kind: 'screen' | 'area' | 'window') => void) | null = null;
export function setShellScreenshot(fn: (kind: 'screen' | 'area' | 'window') => void) {
  screenshot = fn;
}

function onHotkey(id: string) {
  switch (id) {
    // The helper reports the Copilot key as "spotlight"; "copilot" is accepted too.
    case 'spotlight':
    case 'copilot':
      return void toggle('spotlight');
    case 'launchpad':
      return void toggle('launchpad');
    case 'missionControl':
      return void toggle('mission');
    case 'controlCenter':
      return void toggle('control');
    case 'notificationCenter':
      return void toggle('notifications');
    case 'showDesktop':
      return void toggle('desktop');
    case 'forceQuit':
      return void toPointerDisplay().then(() => sys().setOverlay('forcequit'));
    case 'lock':
      return power.lock();
    case 'screenshot':
      return screenshot?.('screen');
    case 'screenshotArea':
      return screenshot?.('area');
    case 'screenshotWindow':
      return screenshot?.('window');
    case 'appWindows':
      return useSwitcher.getState().cycleWindows();
    default:
      return undefined;
  }
}

export function startHotkeys(): () => void {
  void desktop()
    .hotkeys({ enabled: true })
    .then(() => setGlobalShortcuts(true))
    .catch((err: Error) => console.warn(`[hotkeys] ${err.message}`));
  const off = desktop().onEvent((evt) => {
    if (evt.type === 'helper-restarted') return; // the main process re-sends the last setting
    if (evt.type !== 'helper') return;
    if (evt.event === 'hotkey') onHotkey(String(evt.data?.id));
    else if (evt.event === 'switcher') {
      const d = evt.data as { type: string; reverse?: boolean; delta?: number; action?: string };
      const sw = useSwitcher.getState();
      if (d.type === 'start') void toPointerDisplay().then(() => sw.start(!!d.reverse));
      else if (d.type === 'step') sw.step(d.delta ?? 1);
      else if (d.type === 'commit') void sw.commit();
      else if (d.type === 'cancel') sw.cancel();
      else if (d.type === 'action' && d.action) void sw.action(d.action);
    }
  });
  return () => {
    off();
    setGlobalShortcuts(false);
    void desktop()
      .hotkeys(null)
      .catch(() => undefined);
  };
}
