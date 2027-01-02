/**
 * Deep theme (Windhawk, opt-in) in shell mode: asks the helper for its status
 * and runs apply / restore / uninstall (electron/deep-theme.cjs downloads the
 * pinned installer first; the helper's elevated runner does the rest). The
 * Settings pane (src/apps/settings/DeepThemePane.tsx) reads this store, and
 * windowsLook.ts turns YourMac's traffic lights off while the person's own
 * caption-buttons customizer is on (C1).
 *
 * Nothing here runs unless the person asks: status is read once at start
 * (it only looks), and a change happens only from the pane's buttons.
 */
import { create } from 'zustand';
import { isShellMode, native } from '../../system/native';
import { parseResult, parseStatus, type DeepThemeAction, type DeepThemeProgress, type DeepThemeResult, type DeepThemeStatus } from '../../system/deepTheme';

interface DeepThemeStore {
  status: DeepThemeStatus | null;
  /** Why the status could not be read (helper not running, classic mode). */
  statusError: string | null;
  /** The change running from this YourMac, if any. */
  busy: DeepThemeAction | null;
  progress: DeepThemeProgress | null;
  last: { action: DeepThemeAction; result: DeepThemeResult } | null;
}

export const useDeepTheme = create<DeepThemeStore>()(() => ({ status: null, statusError: null, busy: null, progress: null, last: null }));

let listening = false;
function listen() {
  if (listening || !native?.desktop) return;
  listening = true;
  native.desktop.onEvent((evt) => {
    if (evt.type === 'helper' && evt.event === 'deepTheme.progress') {
      const d = evt.data as { step?: unknown; detail?: unknown } | null;
      if (d && typeof d.step === 'string') {
        const detail = d.detail && typeof d.detail === 'object' ? (d.detail as Record<string, unknown>) : {};
        useDeepTheme.setState({ progress: { step: d.step, detail } });
      }
    } else if (evt.type === 'helper-restarted') {
      void refreshDeepTheme();
    }
  });
}

export async function refreshDeepTheme(): Promise<DeepThemeStatus | null> {
  if (!isShellMode || !native?.desktop) return null;
  listen();
  try {
    const st = parseStatus(await native.desktop.helper('deepTheme.status'));
    useDeepTheme.setState({ status: st, statusError: st ? null : 'The helper gave no answer.' });
    return st;
  } catch (err) {
    useDeepTheme.setState({ statusError: (err as Error).message });
    return null;
  }
}

export async function runDeepTheme(action: DeepThemeAction): Promise<DeepThemeResult> {
  if (!isShellMode || !native?.desktop) throw new Error('Deep theme works while YourMac is your desktop.');
  if (useDeepTheme.getState().busy) throw new Error('A Deep theme change is already running.');
  listen();
  useDeepTheme.setState({ busy: action, progress: null, last: null });
  let result: DeepThemeResult;
  try {
    result = parseResult(await native.desktop.helper('deepTheme.run', { action }));
  } catch (err) {
    result = { ...parseResult(null), error: (err as Error).message };
  }
  useDeepTheme.setState({ busy: null, progress: null, last: { action, result } });
  await refreshDeepTheme();
  return result;
}
