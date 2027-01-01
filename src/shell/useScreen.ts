import { useSyncExternalStore } from 'react';
import { useViewport } from '../system/surface';

/**
 * Viewport size of the surface this component is drawn in, updated on resize.
 * In classic mode that is the whole screen; in shell mode an overlay surface
 * covers one display, so it is that display's size.
 */
export const useScreen = useViewport;

/** Re-render every `ms` milliseconds, aligned to the clock. */
export function useNow(ms = 1000) {
  return useSyncExternalStore(
    (cb) => {
      let t: ReturnType<typeof setTimeout>;
      const tick = () => {
        cb();
        t = setTimeout(tick, ms - (Date.now() % ms));
      };
      t = setTimeout(tick, ms - (Date.now() % ms));
      return () => clearTimeout(t);
    },
    () => Math.floor(Date.now() / ms) * ms,
  );
}
