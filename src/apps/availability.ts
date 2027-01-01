import { isReplaced } from '../system/realApps';
import { APP_MAP } from './registry';

/**
 * Whether Spotlight, Launchpad, the Dock and /Applications list a built-in app.
 *
 * This is the one place that decides it, so they all agree. Hidden apps (About
 * This Mac) are never listed. In the Windows desktop app a built-in copy that
 * has a real Windows equivalent installed (Finder -> File Explorer, Calculator
 * -> Calculator, ...) is not listed either; see src/system/realApps.ts.
 */
export function isInternalAppShown(id: string): boolean {
  const app = APP_MAP[id];
  return !!app && !app.hidden && !isReplaced(id);
}
