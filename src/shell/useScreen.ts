import { useSyncExternalStore } from 'react';

let size = { w: typeof window !== 'undefined' ? window.innerWidth : 1440, h: typeof window !== 'undefined' ? window.innerHeight : 900 };
const subs = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    size = { w: window.innerWidth, h: window.innerHeight };
    subs.forEach((f) => f());
  });
}

/** Viewport size, updated on resize. */
export function useScreen() {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => size,
  );
}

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
