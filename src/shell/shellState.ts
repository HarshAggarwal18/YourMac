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
  set: (patch: Partial<Omit<ShellState, 'set'>>) => void;
}

export const useShell = create<ShellState>()((set) => ({
  snap: null,
  mission: null,
  missionHover: null,
  missionDrag: null,
  menubarRevealed: false,
  set: (patch) => set(patch),
}));
