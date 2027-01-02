import { isWindowsApp } from '../system/native';
import type { AppDefinition } from '../system/types';

export const APPS: AppDefinition[] = [
  {
    id: 'finder',
    name: 'Finder',
    load: () => import('./finder'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 920, h: 560 },
    minSize: { w: 560, h: 320 },
    keywords: ['files', 'explorer', 'folders'],
  },
  { id: 'launchpad', name: 'Launchpad', overlay: 'launchpad', titleBar: 'hud', size: { w: 0, h: 0 }, keywords: ['apps'] },
  {
    id: 'mission',
    name: 'Mission Control',
    overlay: 'mission',
    titleBar: 'hud',
    size: { w: 0, h: 0 },
    keywords: ['windows', 'spaces', 'desktops', 'expose'],
  },
  {
    id: 'browser',
    name: 'Browser',
    load: () => import('./browser'),
    titleBar: 'unified',
    size: { w: 1040, h: 680 },
    minSize: { w: 480, h: 300 },
    keywords: ['web', 'internet', 'safari', 'chrome'],
    opens: ['html', 'htm'],
  },
  {
    id: 'notes',
    // In the Windows app it is listed only while it holds the person's own data, next to the real app.
    name: isWindowsApp ? 'YourMac Notes' : 'Notes',
    load: () => import('./notes'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 900, h: 560 },
    minSize: { w: 600, h: 340 },
    single: true,
  },
  {
    id: 'calendar',
    // In the Windows app it is listed only while it holds the person's own data, next to the real app.
    name: isWindowsApp ? 'YourMac Calendar' : 'Calendar',
    load: () => import('./calendar'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 980, h: 640 },
    minSize: { w: 640, h: 420 },
    single: true,
    keywords: ['events', 'date'],
  },
  {
    id: 'reminders',
    // In the Windows app it is listed only while it holds the person's own data, next to the real app.
    name: isWindowsApp ? 'YourMac Reminders' : 'Reminders',
    load: () => import('./reminders'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 760, h: 520 },
    minSize: { w: 520, h: 320 },
    single: true,
    keywords: ['todo', 'tasks'],
  },
  {
    id: 'music',
    name: 'Music',
    load: () => import('./music'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 960, h: 600 },
    minSize: { w: 640, h: 400 },
    single: true,
    keywords: ['audio', 'songs', 'player'],
    opens: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    load: () => import('./terminal'),
    titleBar: 'standard',
    size: { w: 680, h: 440 },
    minSize: { w: 360, h: 200 },
    keywords: ['shell', 'command', 'zsh', 'console', 'cmd', 'powershell'],
  },
  {
    id: 'calculator',
    name: 'Calculator',
    load: () => import('./calculator'),
    titleBar: 'hud',
    size: { w: 232, h: 372 },
    resizable: false,
    single: true,
    keywords: ['math'],
  },
  {
    id: 'camera',
    name: 'Camera',
    load: () => import('./camera'),
    titleBar: 'standard',
    size: { w: 760, h: 600 },
    minSize: { w: 480, h: 420 },
    single: true,
    keywords: ['photo', 'webcam', 'booth', 'selfie'],
  },
  {
    id: 'settings',
    // On Windows "System Settings" means Windows' own Settings app; this one configures YourMac.
    name: isWindowsApp ? 'YourMac Settings' : 'System Settings',
    load: () => import('./settings'),
    background: 'transparent',
    titleBar: 'unified',
    size: { w: 760, h: 600 },
    minSize: { w: 680, h: 420 },
    single: true,
    keywords: ['preferences', 'control panel', 'wallpaper', 'appearance', 'dark mode', 'dock'],
  },
  {
    id: 'textedit',
    name: 'Text Editor',
    load: () => import('./textedit'),
    titleBar: 'standard',
    size: { w: 640, h: 520 },
    minSize: { w: 320, h: 220 },
    keywords: ['textedit', 'notepad', 'write', 'document'],
    opens: ['txt', 'md', 'json', 'js', 'ts', 'css', 'csv', 'log', 'xml', 'yml', 'yaml', 'ini', 'rtf'],
  },
  {
    id: 'preview',
    name: 'Preview',
    load: () => import('./preview'),
    titleBar: 'unified',
    size: { w: 760, h: 560 },
    minSize: { w: 320, h: 240 },
    keywords: ['image', 'photo', 'viewer', 'pictures'],
    opens: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'mp4', 'webm', 'mov', 'pdf'],
  },
  {
    id: 'clock',
    // In the Windows app it is listed only while it holds the person's own data, next to the real app.
    name: isWindowsApp ? 'YourMac Clock' : 'Clock',
    load: () => import('./clock'),
    titleBar: 'unified',
    size: { w: 720, h: 500 },
    minSize: { w: 560, h: 400 },
    single: true,
    keywords: ['timer', 'stopwatch', 'alarm', 'world clock'],
  },
  {
    id: 'activity',
    name: 'Activity Monitor',
    load: () => import('./activity'),
    titleBar: 'unified',
    size: { w: 820, h: 540 },
    minSize: { w: 560, h: 320 },
    single: true,
    keywords: ['task manager', 'cpu', 'memory', 'processes'],
  },
  {
    id: 'about',
    name: 'About This Mac',
    load: () => import('./about'),
    titleBar: 'standard',
    size: { w: 300, h: 450 },
    resizable: false,
    single: true,
    hidden: true,
  },
  // Get Info for an app, where its icon can be changed (src/icons/custom/actions.ts openInfo).
  {
    id: 'info',
    name: 'Info',
    load: () => import('./info'),
    titleBar: 'standard',
    size: { w: 320, h: 380 },
    resizable: false,
    hidden: true,
  },
];

export const APP_MAP: Record<string, AppDefinition> = Object.fromEntries(APPS.map((a) => [a.id, a]));

export function appFor(id: string): AppDefinition | undefined {
  return APP_MAP[id];
}

/** The app that opens a file extension, if any. */
export function appForExtension(ext: string): AppDefinition | undefined {
  return APPS.find((a) => a.opens?.includes(ext.toLowerCase()));
}
