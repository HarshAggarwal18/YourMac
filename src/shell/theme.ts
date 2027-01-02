import { useEffect, useState, useSyncExternalStore } from 'react';
import { native } from '../system/native';
import { useSettings } from '../system/settings';
import { accentHex, buildThemeTokens, hexToRgb, THEME_TOKENS } from '../system/themes';
import { averageColor, loadCustomWallpaper, wallpaperById } from '../system/wallpapers';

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

/** The accent colour as a hex string for the current appearance. */
export function useAccentHex(): string {
  const accent = useSettings((s) => s.accent);
  return accentHex(accent, useTheme());
}

/** Dominant colour of the current wallpaper (sampled for a custom picture). */
export function useWallpaperColor(enabled = true): string | undefined {
  const id = useSettings((s) => s.wallpaper);
  const [custom, setCustom] = useState<string | undefined>();
  useEffect(() => {
    if (!enabled || id !== 'custom') return;
    let live = true;
    const load = () =>
      void loadCustomWallpaper()
        .then((src) => (src ? averageColor(src) : undefined))
        .then((c) => live && setCustom(c));
    load();
    window.addEventListener('yourmac:wallpaper', load);
    return () => {
      live = false;
      window.removeEventListener('yourmac:wallpaper', load);
    };
  }, [id, enabled]);
  if (!enabled) return undefined;
  return id === 'custom' ? custom : wallpaperById(id).tint;
}

/** Applies appearance, theme, accent and accessibility settings to the document. */
export function useApplyTheme() {
  const mode = useTheme();
  const appearance = useSettings((s) => s.appearance);

  // The desktop app's own native windows (dark title bars, acrylic tint) follow
  // the choice too. 'auto' hands it back to Windows, which is what it follows.
  useEffect(() => {
    void native?.system.setAppearance?.(appearance).catch(() => undefined);
  }, [appearance]);
  const accent = useSettings((s) => s.accent);
  const theme = useSettings((s) => s.theme);
  const strength = useSettings((s) => s.themeStrength);
  const customColor = useSettings((s) => s.themeColor);
  const reduceMotion = useSettings((s) => s.reduceMotion);
  const reduceTransparency = useSettings((s) => s.reduceTransparency);
  const increaseContrast = useSettings((s) => s.increaseContrast);
  const wallpaperColor = useWallpaperColor(theme === 'wallpaper');

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = mode;
    const color = accentHex(accent, mode);
    root.style.setProperty('--accent', color);
    root.style.setProperty('--accent-rgb', hexToRgb(color).join(', '));
    root.dataset.motion = reduceMotion ? 'reduced' : 'full';
    root.dataset.transparency = reduceTransparency ? 'reduced' : 'full';
    root.dataset.contrast = increaseContrast ? 'more' : 'normal';
    root.dataset.colorTheme = theme;

    const tokens = buildThemeTokens({ theme, mode, strength, customColor, wallpaperColor, reduceTransparency, increaseContrast });
    for (const name of THEME_TOKENS) {
      if (tokens[name]) root.style.setProperty(name, tokens[name]);
      else root.style.removeProperty(name);
    }
  }, [mode, accent, theme, strength, customColor, wallpaperColor, reduceMotion, reduceTransparency, increaseContrast]);
}
