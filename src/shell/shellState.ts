import { create } from 'zustand';
import type { Rect } from '../system/types';

/** Transient UI state shared between shell components (not persisted). */
interface ShellState {
  /** Preview rectangle shown while a window is dragged to a screen edge. */
  snap: Rect | null;
  /** Target rects for windows while Mission Control or App Exposé is open. */
  mission: Record<string, Rect> | null;
  missionHover: string | null;
  /** Window being dragged inside Mission Control. */
  missionDrag: string | null;
  /** Dock is revealed (autohide) or a full-screen window lets the menu bar slide in. */
  menubarRevealed: boolean;
  /** The Downloads stack open above the Dock, anchored at a screen point. */
  dockStack: { path: string; x: number; y: number } | null;
  /** An icon is being dragged in the Dock (it keeps the mouse until released). */
  dockDragging: boolean;
  /** Shell mode: the menu bar window (by name) that has a menu open and takes every click. */
  menubarOpen: string | null;
  /**
   * The app App Exposé shows ("Show All Windows" in a Dock menu): a YourMac app
   * or a Windows app (its appKeyOf key). Null: the app in front. Cleared when it closes.
   */
  exposeApp: { kind: 'int'; appId: string } | { kind: 'ext'; key: string } | null;
  set: (patch: Partial<Omit<ShellState, 'set'>>) => void;
}

export const useShell = create<ShellState>()((set) => ({
  snap: null,
  mission: null,
  missionHover: null,
  missionDrag: null,
  menubarRevealed: false,
  dockStack: null,
  dockDragging: false,
  menubarOpen: null,
  exposeApp: null,
  set: (patch) => set(patch),
}));

/** App Exposé for one app: its windows spread out, like "Show All Windows" on a Mac. */
export function showAppExpose(app: NonNullable<ShellState['exposeApp']>, setOverlay: (o: 'expose') => void) {
  useShell.getState().set({ exposeApp: app });
  setOverlay('expose');
}
