/**
 * What YourMac asks the native helper to change about other apps' windows and
 * about Windows' own settings, from the Windows apps settings (System Settings ›
 * Desktop & Dock). Pure: src/shell/native/windowsLook.ts sends the results, and
 * tests/unit/windowslook.test.ts checks them.
 *
 * The helper records every original value before it writes, puts a value back
 * only if it still holds what YourMac wrote, and undoes everything when YourMac
 * quits (native/helper, "chrome.*" and "tweaks.*").
 */
import type { Appearance } from './settings';

/** The settings this depends on (a slice of SettingsState). */
export interface WindowsLookSettings {
  windowButtons: boolean;
  windowBorders: boolean;
  matchWindowsAppearance: boolean;
  windowsSnapTweaks: boolean;
  appearance: Appearance;
  /** Whether the person picked the Appearance (the default Light is not a choice). */
  appearanceChosen: boolean;
}

/** "chrome.configure" arguments. */
export interface ChromeConfig {
  trafficLights: boolean;
  border: 'mac' | 'default';
  appearance: 'light' | 'dark';
}

/** The per-user Windows settings the helper's "tweaks.apply" can change, as YourMac wants them. */
export interface TweakValues {
  /** Personalize AppsUseLightTheme and SystemUsesLightTheme. */
  darkMode?: 'light' | 'dark';
  /** The Snap layouts pop-up on the maximize button (EnableSnapAssistFlyout). */
  snapFlyout?: boolean;
  /** The snap bar at the top of the screen while dragging a window (EnableSnapBar). */
  snapBar?: boolean;
  /** Shaking a title bar minimizes the other windows (DisallowShaking). */
  aeroShake?: boolean;
  /**
   * Show window contents while dragging (SPI_SETDRAGFULLWINDOWS). The helper
   * can turn it on, but YourMac never asks by default: people turn it off for
   * performance ("Adjust for best performance").
   */
  dragFullWindows?: boolean;
  /** The accent colour on title bars and window borders (DWM ColorPrevalence). */
  accentTitleBars?: boolean;
}

export type TweakName = keyof TweakValues;

export const TWEAK_NAMES: TweakName[] = ['darkMode', 'snapFlyout', 'snapBar', 'aeroShake', 'dragFullWindows', 'accentTitleBars'];

/** `appearance` is YourMac's resolved Light or Dark, which is what Auto currently shows. */
export function chromeConfig(s: WindowsLookSettings, appearance: 'light' | 'dark'): ChromeConfig {
  return { trafficLights: s.windowButtons, border: s.windowBorders ? 'mac' : 'default', appearance };
}

/**
 * The Windows settings YourMac wants while it is the desktop. A setting that
 * is missing is one YourMac leaves to the person (and puts back if it changed it).
 *
 * Light/dark is written only when the person has picked Light or Dark as
 * YourMac's Appearance: the default Light is not a choice (Windows' dark mode
 * can be an accessibility choice), and in Auto YourMac follows Windows
 * (prefers-color-scheme), so writing Windows' value would make it follow itself.
 */
export function desiredTweaks(s: WindowsLookSettings): TweakValues {
  const out: TweakValues = {};
  if (s.matchWindowsAppearance && s.appearanceChosen && (s.appearance === 'light' || s.appearance === 'dark')) out.darkMode = s.appearance;
  // A Mac has no accent-coloured title bars; the border colour comes from chrome.configure.
  if (s.windowBorders) out.accentTitleBars = false;
  if (s.windowsSnapTweaks) {
    out.snapFlyout = false;
    out.snapBar = false;
    out.aeroShake = false;
  }
  return out;
}

/**
 * What to send to get from `sent` (what the helper has confirmed, or null for
 * a helper that has changed nothing yet) to `want`: the values to apply, and
 * the names to put back because YourMac no longer wants them.
 */
export function tweakChanges(sent: TweakValues | null, want: TweakValues): { apply: TweakValues; restore: TweakName[] } {
  const apply: TweakValues = {};
  const restore: TweakName[] = [];
  for (const name of TWEAK_NAMES) {
    const next = want[name];
    const prev = sent ? sent[name] : undefined;
    if (next !== undefined && next !== prev) (apply as Record<TweakName, unknown>)[name] = next;
    else if (next === undefined && prev !== undefined) restore.push(name);
  }
  return { apply, restore };
}

/** Which Windows apps setting a tweak belongs to, for telling the person what needs a sign-in. */
export function settingOfTweak(name: string): 'matchWindowsAppearance' | 'windowBorders' | 'windowsSnapTweaks' | null {
  if (name === 'darkMode') return 'matchWindowsAppearance';
  if (name === 'accentTitleBars') return 'windowBorders';
  if (name === 'snapFlyout' || name === 'snapBar' || name === 'aeroShake' || name === 'dragFullWindows') return 'windowsSnapTweaks';
  return null;
}
