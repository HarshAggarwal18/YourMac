/**
 * Focus hand-back and Show Desktop in shell mode.
 *
 * When Spotlight, Mission Control or a dialog closes, its window gives up
 * focus and Windows would pick whichever window happens to be next. A Mac
 * returns you to what you were using, so we do that explicitly, unless the
 * overlay itself just switched you to something else.
 */
import { native } from '../../system/native';
import { useSystem, type SystemState } from '../../system/store';
import { focusedWindow } from '../../system/surface';
import { focusWindow, minimizeWindow, useExternal } from './external';
import { anyWindowActive, focusNative } from './windows';

const desktop = () => native!.desktop!;

const modal = (s: SystemState) => !!((s.overlay && s.overlay !== 'desktop') || s.alert || s.quickLook || s.contextMenu);

function handBack() {
  setTimeout(() => {
    const s = useSystem.getState();
    const ext = useExternal.getState();
    if (modal(s) || ext.front !== null || anyWindowActive()) return; // something already has focus
    if (focusedWindow() && !s.focusedId) return; // focus is in a YourMac surface on purpose
    if (s.focusedId) focusNative(s.focusedId);
    else if (ext.lastFront !== null && ext.windows[ext.lastFront]) void focusWindow(ext.lastFront);
  }, 150);
}

/** Other apps' windows that Show Desktop minimized, to bring back afterwards. */
let minimizedByUs: number[] = [];

async function showDesktop(on: boolean) {
  if (on) {
    try {
      const r = (await desktop().helper('windows.minimizeAll', {})) as { minimized?: number[] } | number[];
      minimizedByUs = Array.isArray(r) ? r : (r.minimized ?? []);
    } catch {
      minimizedByUs = Object.values(useExternal.getState().windows)
        .filter((w) => !w.minimized)
        .map((w) => w.hwnd);
      for (const h of minimizedByUs) await minimizeWindow(h);
    }
    return;
  }
  const list = minimizedByUs;
  minimizedByUs = [];
  // Restore bottom-most first so the front window ends up in front again.
  for (const h of [...list].reverse()) await desktop().helper('window.restore', { hwnd: h }).catch(() => undefined);
}

export function startFocusKeeper(withHelper: boolean): () => void {
  return useSystem.subscribe((s, p) => {
    if (modal(p) && !modal(s)) handBack();
    const wasDesktop = p.overlay === 'desktop';
    const isDesktop = s.overlay === 'desktop';
    if (withHelper && wasDesktop !== isDesktop) void showDesktop(isDesktop);
  });
}
