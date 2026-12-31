import { useEffect, useSyncExternalStore } from 'react';
import { ACCENTS, useSettings } from '../system/settings';

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function useSystemDark() {
  return useSyncExternalStore(
    (cb) => {
      media?.addEventListener('change', cb);
      return () => media?.removeEventListener('change', cb);
    },
    () => !!media?.matches,
  );
}

/** Resolved appearance: 'light' or 'dark'. */
export function useTheme(): 'light' | 'dark' {
  const appearance = useSettings((s) => s.appearance);
  const sysDark = useSystemDark();
  return appearance === 'auto' ? (sysDark ? 'dark' : 'light') : appearance;
}

function hexToRgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** Applies appearance, accent and accessibility settings to the document. */
export function useApplyTheme() {
  const theme = useTheme();
  const accent = useSettings((s) => s.accent);
  const reduceMotion = useSettings((s) => s.reduceMotion);
  const reduceTransparency = useSettings((s) => s.reduceTransparency);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    let color = ACCENTS[accent] ?? ACCENTS.blue;
    if (accent === 'blue' && theme === 'dark') color = '#0a84ff';
    root.style.setProperty('--accent', color);
    root.style.setProperty('--accent-rgb', hexToRgb(color));
    root.dataset.motion = reduceMotion ? 'reduced' : 'full';
    root.dataset.transparency = reduceTransparency ? 'reduced' : 'full';
  }, [theme, accent, reduceMotion, reduceTransparency]);
}
