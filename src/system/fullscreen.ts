import { native } from './native';
import { useSettings } from './settings';
import { focusedWindow } from './surface';

type KeyboardLock = { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void };

/**
 * In a web browser, go full screen and ask for keyboard lock (Chromium), so
 * shortcuts such as Ctrl+W, Ctrl+N and Ctrl+T reach YourMac instead of the
 * browser. Hold Esc to leave full screen. Must run from a click or key press.
 * The desktop app is always full screen and needs none of this.
 */
export async function enterImmersive(): Promise<void> {
  if (native || !useSettings.getState().browserFullScreen) return;
  const win = focusedWindow() ?? window;
  try {
    if (!win.document.fullscreenElement) await win.document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await (win.navigator as Navigator & { keyboard?: KeyboardLock }).keyboard?.lock?.();
  } catch {
    /* Not allowed here (iframe, older browser): carry on windowed. */
  }
}

export function leaveImmersive(): void {
  const win = focusedWindow() ?? window;
  (win.navigator as Navigator & { keyboard?: KeyboardLock }).keyboard?.unlock?.();
  if (win.document.fullscreenElement) void win.document.exitFullscreen().catch(() => undefined);
}
