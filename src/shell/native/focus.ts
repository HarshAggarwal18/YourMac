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
import { focusedSurface } from '../../system/surface';
import { focusWindow, minimizeWindow, useExternal } from './external';
import { anyWindowActive, focusNative } from './windows';

const desktop = () => native!.desktop!;

const modal = (s: SystemState) => !!((s.overlay && s.overlay !== 'desktop') || s.alert || s.quickLook || s.contextMenu);

/** What had focus when the current overlay, dialog or menu opened. */
interface Before {
  windowId: string | null;
  external: number | null;
}
let before: Before | null = null;

function remember() {
  before = { windowId: useSystem.getState().focusedId, external: useExternal.getState().front };
}

function handBack() {
  const b = before;
  before = null;
  setTimeout(() => {
    const s = useSystem.getState();
    const ext = useExternal.getState();
    if (modal(s) || ext.front !== null || anyWindowActive()) return; // something already has focus
    // Focus in a bar or the desktop is on purpose. Focus left in the overlay
    // is not: Windows keeps a hidden window active, so without this the keys
    // would go to the closed overlay.
    const f = focusedSurface();
    if (f && f.kind !== 'overlay') return;
    // Back to what was in use when it opened.
    const windowId = b ? b.windowId : s.focusedId;
    const external = b ? b.external : ext.lastFront;
    if (import.meta.env.DEV) console.info(`[focus] hand back to ${windowId ?? external ?? 'nothing'}`);
    if (windowId && s.windows[windowId]) focusNative(windowId);
    else if (external !== null && ext.windows[external]) void focusWindow(external);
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
    if (!modal(p) && modal(s)) remember();
    if (modal(p) && !modal(s)) handBack();
    const wasDesktop = p.overlay === 'desktop';
    const isDesktop = s.overlay === 'desktop';
    if (withHelper && wasDesktop !== isDesktop) void showDesktop(isDesktop);
  });
}
