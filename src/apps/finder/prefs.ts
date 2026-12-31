import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type View = 'icons' | 'list' | 'columns' | 'gallery';
export type SortKey = 'name' | 'mtime' | 'size' | 'kind';

interface Prefs {
  view: View;
  sortKey: SortKey;
  sortDir: 1 | -1;
  pathBar: boolean;
  statusBar: boolean;
  sidebar: boolean;
  showHidden: boolean;
  iconSize: number;
  set(p: Partial<Omit<Prefs, 'set'>>): void;
}

export const useFinderPrefs = create<Prefs>()(
  persist(
    (set) => ({
      view: 'icons',
      sortKey: 'name',
      sortDir: 1,
      pathBar: false,
      statusBar: false,
      sidebar: true,
      showHidden: false,
      iconSize: 64,
      set: (p) => set(p),
    }),
    { name: 'yourmac.finder', partialize: ({ set: _set, ...rest }) => rest },
  ),
);

/** Items copied with ⌘C, shared by every Finder window and the desktop. */
export const finderClipboard: { paths: string[] } = { paths: [] };
