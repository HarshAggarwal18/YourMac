/**
 * The global shortcuts of shell mode, as the native helper implements them
 * (native/helper/src/keys.rs). Shown in System Settings › Keyboard and the
 * README. They work whichever app is in front.
 */
export const GLOBAL_SHORTCUTS: [string, string][] = [
  ['Switch apps (hold Alt, press Tab)', 'Alt+Tab'],
  ['Switch apps backwards', 'Alt+Shift+Tab'],
  ['Next window of the same app', 'Alt + the key above Tab'],
  ['Spotlight', 'Alt+Space, Win+S or the Copilot key'],
  ['Launchpad', 'Win (tap) or Ctrl+Esc'],
  ['Mission Control', 'Win+Tab'],
  ['Show Desktop', 'Win+D or Win+M'],
  ['Control Center', 'Win+A'],
  ['Notification Center', 'Win+N'],
  ['Force Quit', 'Alt+Win+Esc'],
  ['Lock screen (Windows lock screen)', 'Ctrl + left Alt + Q'],
  ['Screenshot: screen / area / window', 'Alt+Shift+3 / 4 / 5'],
  ['Emergency exit to plain Windows (either Alt)', 'Ctrl+Alt+Shift+Backspace'],
];

/** Keys Windows keeps for itself, whatever YourMac does. */
export const RESERVED_BY_WINDOWS =
  'Ctrl+Alt+Del and Win+L always go to Windows. Ctrl+Tab and Ctrl+Space are left to apps (browser tabs, input methods). Right Alt is left alone where it types characters (AltGr).';
