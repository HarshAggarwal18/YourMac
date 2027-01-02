import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { IconStyle, ThemeId } from './themes';
import type { PointerChoice } from './pointer';

export type Appearance = 'light' | 'dark' | 'auto';
export type DockPosition = 'bottom' | 'left' | 'right';
export type MinimizeEffect = 'genie' | 'scale';
export type HotCornerAction =
  | 'none'
  | 'mission'
  | 'launchpad'
  | 'desktop'
  | 'notifications'
  | 'lock'
  | 'sleep'
  | 'spotlight';
export type Accent = 'blue' | 'purple' | 'pink' | 'red' | 'orange' | 'yellow' | 'green' | 'graphite';

export const ACCENTS: Record<Accent, string> = {
  blue: '#007aff',
  purple: '#a550a7',
  pink: '#f74f9e',
  red: '#e0383e',
  orange: '#f7821b',
  yellow: '#ffc600',
  green: '#62ba46',
  graphite: '#8c8c8c',
};

/**
 * The Dock of the browser build, and of a first start before the app list is
 * known. The Windows desktop app replaces a Dock that still equals this with a
 * Mac-style Dock of the person's real apps once the list arrives
 * (migrateDock in src/system/realApps.ts), so changing it changes who is migrated.
 */
export const DEFAULT_DOCK = [
  'finder',
  'launchpad',
  'browser',
  'notes',
  'calendar',
  'reminders',
  'music',
  'terminal',
  'calculator',
  'camera',
  'settings',
];

export interface SettingsState {
  userName: string;
  computerName: string;
  avatarColor: string;
  appearance: Appearance;
  /**
   * The person has picked an Appearance themselves (the Appearance pane, the
   * Control Center button or Spotlight's dark-mode command). Until then the
   * default Light is not a choice, so Windows' own light/dark is left alone
   * (matchWindowsAppearance, src/system/windowsLook.ts).
   */
  appearanceChosen: boolean;
  accent: Accent;
  /** System-wide colour theme for windows, menus, the Dock and apps. */
  theme: ThemeId;
  /** 0–100, how strongly the theme tints surfaces (50 = as designed). */
  themeStrength: number;
  /** Colour of the Custom theme. */
  themeColor: string;
  iconStyle: IconStyle;
  /** Your own icons and pack icons take the Dark, Clear and Tinted looks too (off: shown as they are). */
  customIconsFollowLook: boolean;
  increaseContrast: boolean;
  wallpaper: string;
  dockSize: number;
  dockMagnification: boolean;
  dockMagnifiedSize: number;
  dockPosition: DockPosition;
  dockAutohide: boolean;
  dockPinned: string[];
  showIndicators: boolean;
  showRecents: boolean;
  minimizeEffect: MinimizeEffect;
  minimizeToAppIcon: boolean;
  /** Clicking the Dock icon of the app in front minimizes its windows. */
  dockClickMinimizes: boolean;
  /** Shell mode: hide the Windows taskbar while YourMac is the desktop. */
  hideTaskbar: boolean;
  /**
   * Shell mode: Mac traffic lights over Windows apps' own caption buttons.
   * This and the three settings below change how other apps' windows look
   * (src/shell/native/windowsLook.ts); all of it is undone when YourMac quits.
   */
  windowButtons: boolean;
  /** Rounded corners and a thin border matching Light/Dark on Windows apps, no accent colour on title bars. */
  windowBorders: boolean;
  /** Windows' own light/dark mode follows YourMac's Appearance once the person has picked Light or Dark (never in Auto). */
  matchWindowsAppearance: boolean;
  /** No Snap layouts pop-up or snap bar, no Shake to minimize. */
  windowsSnapTweaks: boolean;
  /**
   * Set for people who were already using YourMac before the Windows apps
   * settings existed (see migrateSettings): they get a one-time note about
   * them, because the shell-mode consent screen they agreed to did not list them.
   */
  windowsLookNotice: boolean;
  /**
   * Shell mode: the mouse pointer (src/system/pointer.ts): Windows' own, YourMac's
   * Mac-style pointer in Graphite or Snow, or an imported pointer pack. Windows'
   * own pointers come back when YourMac quits.
   */
  pointer: PointerChoice;
  /** YourMac's pointers get a soft shadow (Windows' own pointer shadow is turned off meanwhile so there is only one). */
  pointerShadow: boolean;
  /** Like windowsLookNotice, for the pointer: set for people who turned on shell mode before it existed (see migrateSettings). */
  pointerNotice: boolean;
  titlebarDoubleClick: 'zoom' | 'minimize' | 'none';
  clock24h: boolean;
  showSeconds: boolean;
  showDate: boolean;
  showBatteryPercent: boolean;
  reduceMotion: boolean;
  /** In a web browser: go full screen and capture shortcuts like Ctrl+W on login. */
  browserFullScreen: boolean;
  /** Where Spotlight's "Search the web" row sends the query. */
  searchEngine: 'google' | 'bing' | 'duckduckgo';
  reduceTransparency: boolean;
  hotCorners: { tl: HotCornerAction; tr: HotCornerAction; bl: HotCornerAction; br: HotCornerAction };
  brightness: number;
  nightShift: boolean;
  volume: number;
  focusMode: boolean;
  bootAnimation: boolean;
  desktopIcons: Record<string, { x: number; y: number }>;
  tags: Record<string, string[]>;
  tilingMargins: boolean;
  pcKeyLabels: boolean;
  terminalTheme: 'basic' | 'pro' | 'homebrew' | 'ocean';
  terminalFontSize: number;
  /** Apps whose notifications are turned off. */
  mutedApps: string[];
  muted: boolean;
  set: (patch: Partial<SettingsState>) => void;
  reset: () => void;
}

type Data = Omit<SettingsState, 'set' | 'reset'>;

export const defaultSettings: Data = {
  userName: 'Guest',
  computerName: 'YourMac',
  avatarColor: '#5e5ce6',
  appearance: 'light',
  appearanceChosen: false,
  accent: 'blue',
  theme: 'default',
  themeStrength: 50,
  themeColor: '#5b8def',
  iconStyle: 'default',
  customIconsFollowLook: false,
  increaseContrast: false,
  wallpaper: 'headlands',
  dockSize: 54,
  dockMagnification: true,
  dockMagnifiedSize: 88,
  dockPosition: 'bottom',
  dockAutohide: false,
  dockPinned: DEFAULT_DOCK,
  showIndicators: true,
  showRecents: true,
  minimizeEffect: 'genie',
  minimizeToAppIcon: false,
  dockClickMinimizes: true,
  hideTaskbar: true,
  windowButtons: true,
  windowBorders: true,
  matchWindowsAppearance: true,
  windowsSnapTweaks: true,
  windowsLookNotice: false,
  pointer: 'graphite',
  pointerShadow: true,
  pointerNotice: false,
  titlebarDoubleClick: 'zoom',
  clock24h: false,
  showSeconds: false,
  showDate: true,
  showBatteryPercent: false,
  reduceMotion: false,
  browserFullScreen: true,
  searchEngine: 'google',
  reduceTransparency: false,
  hotCorners: { tl: 'none', tr: 'none', bl: 'none', br: 'none' },
  brightness: 1,
  nightShift: false,
  volume: 0.6,
  focusMode: false,
  bootAnimation: true,
  desktopIcons: {},
  tags: {},
  tilingMargins: false,
  pcKeyLabels: false,
  terminalTheme: 'basic',
  terminalFontSize: 12,
  mutedApps: [],
  muted: false,
};

/** The version of the stored settings; migrateSettings brings older ones up to it. */
export const SETTINGS_VERSION = 3;

/**
 * Brings stored settings from an older version up to date. Keys that did not
 * exist yet are not filled in here: they take their defaults when the stored
 * settings are merged over defaultSettings.
 *
 * 1 -> 2: the Windows apps settings (window buttons, borders, light/dark and
 * Snap). Someone who turned on shell mode before they existed did not agree
 * to them on the consent screen: windowsLookNotice makes shell mode start with
 * them off and offer them once (src/shell/native/windowsLook.ts). An
 * Appearance other than the old default Light was picked by the person
 * (appearanceChosen); a stored Light cannot be told from the default.
 *
 * 2 -> 3: the Mac-style pointer. Same reason: pointerNotice makes shell mode
 * keep Windows' own pointers for them and offer YourMac's once
 * (src/shell/native/pointer.ts).
 */
export function migrateSettings(persisted: unknown, version: number): Partial<Data> {
  const state: Partial<Data> = persisted && typeof persisted === 'object' ? { ...(persisted as Partial<Data>) } : {};
  if (version < 2) {
    state.windowsLookNotice = true;
    if (state.appearanceChosen === undefined) state.appearanceChosen = state.appearance === 'dark' || state.appearance === 'auto';
  }
  if (version < 3) state.pointerNotice = true;
  return state;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaultSettings,
      set: (patch) => set(patch),
      reset: () => set(defaultSettings),
    }),
    {
      name: 'yourmac.settings',
      version: SETTINGS_VERSION,
      migrate: (persisted, version) => migrateSettings(persisted, version) as SettingsState,
      partialize: ({ set: _s, reset: _r, ...data }) => data,
      merge: (persisted, current) => ({ ...current, ...(persisted as Partial<Data>) }),
    },
  ),
);

export const settings = () => useSettings.getState();
