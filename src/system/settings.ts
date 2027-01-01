import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { IconStyle, ThemeId } from './themes';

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
  accent: Accent;
  /** System-wide colour theme for windows, menus, the Dock and apps. */
  theme: ThemeId;
  /** 0–100, how strongly the theme tints surfaces (50 = as designed). */
  themeStrength: number;
  /** Colour of the Custom theme. */
  themeColor: string;
  iconStyle: IconStyle;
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
  accent: 'blue',
  theme: 'default',
  themeStrength: 50,
  themeColor: '#5b8def',
  iconStyle: 'default',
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

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaultSettings,
      set: (patch) => set(patch),
      reset: () => set(defaultSettings),
    }),
    {
      name: 'yourmac.settings',
      version: 1,
      partialize: ({ set: _s, reset: _r, ...data }) => data,
      merge: (persisted, current) => ({ ...current, ...(persisted as Partial<Data>) }),
    },
  ),
);

export const settings = () => useSettings.getState();
