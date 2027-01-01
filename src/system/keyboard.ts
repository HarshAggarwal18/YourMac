import { menuBarFor, shortcutItems } from './menus';
import { power } from './power';
import { isEditable, matches } from './shortcuts';
import { isShellMode } from './native';
import { activeAppId, sys } from './store';
import { forEachSurface } from './surface';

/** Text-editing shortcuts that an input or editor should handle natively. */
const TEXT_KEYS = new Set(['⌘Z', '⇧⌘Z', '⌘X', '⌘C', '⌘V', '⌘A']);

/**
 * Keys a text field needs for itself: the editing shortcuts, caret movement
 * and deletion (with or without modifiers), and any unmodified key such as
 * Space. Menu items with these shortcuts don't fire while typing.
 */
function fieldKey(sc: string): boolean {
  if (TEXT_KEYS.has(sc) || /^[⇧⌥⌘]*[←→↑↓⌫⌦]$/.test(sc)) return true;
  return !/[⌘⌃⌥]/.test(sc) && !/^⇧?F\d+$/.test(sc);
}

/**
 * Shell mode with the native helper: the helper owns the system shortcuts
 * (Alt+Space, Win+Tab...) globally, so the page must not also react to the
 * classic ones (Ctrl+Space would steal the input-method switch, F3/F4 the
 * laptop's Fn keys).
 */
let globalKeys = false;
export function setGlobalShortcuts(on: boolean) {
  globalKeys = on;
}

let screenshotHandler: (() => void) | null = null;
export function setScreenshotHandler(fn: () => void) {
  screenshotHandler = fn;
}

/** The classic system shortcuts (no helper). Returns true if one matched. */
function systemShortcut(e: KeyboardEvent, s: ReturnType<typeof sys>, handled: () => void): boolean {
  const plainF = (k: string) => e.key === k && !e.ctrlKey && !e.altKey;
  if (matches(e, '⌘Space')) s.toggleOverlay('spotlight');
  else if (plainF('F3')) s.toggleOverlay('mission');
  else if (plainF('F4')) s.toggleOverlay('launchpad');
  else if (plainF('F11')) s.toggleOverlay('desktop');
  else if (matches(e, '⌥⌘⎋')) s.setOverlay('forcequit');
  else if (matches(e, '⌃⌘Q')) power.lock();
  else if (matches(e, '⇧⌘3') || matches(e, '⇧⌘4')) screenshotHandler?.();
  else return false;
  handled();
  return true;
}

/**
 * One keyboard dispatcher for the whole desktop, in the order a Mac uses:
 * system shortcuts, then the active app's menu shortcuts, then the
 * Control-arrow Spaces shortcuts.
 */
export function installKeyboard(): () => void {
  const onKey = (e: KeyboardEvent) => {
    const s = sys();
    if (s.phase !== 'desktop' || e.defaultPrevented) return;
    const editable = isEditable(e.target);
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    if (globalKeys) {
      // Only what the helper doesn't cover: app menu shortcuts, then Spaces.
    } else if (systemShortcut(e, s, handled)) {
      return;
    }

    if (s.overlay) {
      // Overlays handle their own keys. Escape always gets you out.
      if (e.key === 'Escape' && ['desktop', 'control', 'notifications', 'expose', 'mission'].includes(s.overlay)) {
        handled();
        s.setOverlay(null);
      }
      return;
    }
    if (s.contextMenu || s.alert || s.quickLook) return;

    const appId = activeAppId(s);
    const menus = menuBarFor(appId, s.focusedId, s.focusedId ? s.menus[s.focusedId] : undefined);
    for (const it of shortcutItems(menus)) {
      if (!matches(e, it.shortcut!)) continue;
      if (editable && fieldKey(it.shortcut!)) return;
      handled();
      it.action!();
      return;
    }

    if (!editable) {
      const normal = s.spaces;
      const idx = normal.findIndex((sp) => sp.id === s.currentSpace);
      if (matches(e, '⌃→') && idx < normal.length - 1) {
        handled();
        s.switchSpace(normal[idx + 1].id);
      } else if (matches(e, '⌃←') && idx > 0) {
        handled();
        s.switchSpace(normal[idx - 1].id);
      } else if (matches(e, '⌃↑')) {
        handled();
        s.toggleOverlay('mission');
      } else if (matches(e, '⌃↓')) {
        handled();
        s.toggleOverlay('expose');
      }
    }
  };
  if (!isShellMode) {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }
  // Shell mode: every YourMac window gets the same dispatcher.
  return forEachSurface((surface) => {
    surface.win.addEventListener('keydown', onKey);
    return () => surface.win.removeEventListener('keydown', onKey);
  });
}
