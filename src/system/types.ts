import type { ComponentType } from 'react';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type MenuItem =
  | {
      label: string;
      shortcut?: string;
      action?: () => void;
      disabled?: boolean;
      checked?: boolean;
      submenu?: MenuItem[];
      /** Show an icon in front of the label (context menus, tags). */
      icon?: React.ReactNode;
      /** Shortcut is registered but the item is hidden from the menu. */
      hidden?: boolean;
    }
  | { separator: true };

export interface MenuDef {
  title: string;
  items: MenuItem[];
}

/**
 * How the window chrome is drawn.
 * - standard: 28px title bar with a centered title, content underneath
 * - unified: the app draws its own toolbar; traffic lights float over it
 * - hud: content fills the whole window (Calculator, Clock)
 */
export type TitleBarStyle = 'standard' | 'unified' | 'hud';

export interface AppProps {
  windowId: string;
  props: Record<string, unknown>;
}

export interface AppDefinition {
  id: string;
  name: string;
  /** Loaded lazily so each app becomes its own chunk. Omitted for system features. */
  load?: () => Promise<{ default: ComponentType<AppProps> }>;
  /** System features that open an overlay instead of a window. */
  overlay?: Overlay;
  titleBar: TitleBarStyle;
  size: { w: number; h: number };
  minSize?: { w: number; h: number };
  resizable?: boolean;
  /** Only one window. A second launch focuses it. */
  single?: boolean;
  keywords?: string[];
  hidden?: boolean;
  /** File extensions this app opens. */
  opens?: string[];
  /** Background colour painted behind content while loading. */
  background?: string;
}

export type WindowPhase = 'opening' | 'open' | 'closing' | 'minimizing' | 'minimized' | 'restoring';

export interface WindowState {
  id: string;
  appId: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  spaceId: string;
  phase: WindowPhase;
  zoomed: boolean;
  fullscreen: boolean;
  hidden: boolean;
  restore?: Rect;
  /** Set while the window sits in a tile, so dragging it out restores its size. */
  tiled?: boolean;
  /** Space the window lived in before it went full screen. */
  homeSpace?: string;
  props: Record<string, unknown>;
  minimizedAt?: number;
}

export interface Space {
  id: string;
  /** Set for spaces created by a full-screen window. */
  fullscreenWindow?: string;
}

export type Overlay =
  | 'spotlight'
  | 'launchpad'
  | 'mission'
  | 'expose'
  | 'control'
  | 'notifications'
  | 'switcher'
  | 'desktop'
  | 'forcequit';

export interface Notice {
  id: string;
  appId: string;
  title: string;
  body?: string;
  time: number;
  action?: () => void;
}
