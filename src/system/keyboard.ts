import { menuBarFor, shortcutItems } from './menus';
import { power } from './power';
import { isEditable, matches } from './shortcuts';
import { activeAppId, sys } from './store';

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

let screenshotHandler: (() => void) | null = null;
export function setScreenshotHandler(fn: () => void) {
  screenshotHandler = fn;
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

    if (matches(e, '⌘Space')) {
      handled();
      s.toggleOverlay('spotlight');
      return;
    }
    if (e.key === 'F3' && !e.ctrlKey && !e.altKey) {
      handled();
      s.toggleOverlay('mission');
      return;
    }
    if (e.key === 'F4' && !e.ctrlKey && !e.altKey) {
      handled();
      s.toggleOverlay('launchpad');
      return;
    }
    if (e.key === 'F11' && !e.ctrlKey && !e.altKey) {
      handled();
      s.toggleOverlay('desktop');
      return;
    }
    if (matches(e, '⌥⌘⎋')) {
      handled();
      s.setOverlay('forcequit');
      return;
    }
    if (matches(e, '⌃⌘Q')) {
      handled();
      power.lock();
      return;
    }
    if (matches(e, '⇧⌘3') || matches(e, '⇧⌘4')) {
      handled();
      screenshotHandler?.();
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
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
