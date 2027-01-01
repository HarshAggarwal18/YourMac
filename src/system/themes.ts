/**
 * System-wide themes. A theme tints every surface that reads the design
 * tokens in styles/tokens.css: windows, title bars, toolbars, sidebars,
 * menus, popovers, the Dock, Control Center and every app. Tokens are
 * generated from a hue and a saturation so each theme works in both Light
 * and Dark appearance, with or without Reduce transparency.
 */
import { ACCENTS, type Accent } from './settings';

export type ThemeId =
  | 'default'
  | 'wallpaper'
  | 'custom'
  | 'ocean'
  | 'lavender'
  | 'rose'
  | 'sunset'
  | 'sand'
  | 'forest'
  | 'mint'
  | 'slate';

export type IconStyle = 'default' | 'dark' | 'clear' | 'tinted';

export interface ThemeDef {
  id: ThemeId;
  name: string;
  /** Hue in degrees and full-strength saturation in percent. */
  hue: number;
  sat: number;
  /** Accent colour chosen along with the theme. */
  accent?: Accent;
}

export const THEMES: ThemeDef[] = [
  { id: 'default', name: 'Default', hue: 0, sat: 0 },
  { id: 'wallpaper', name: 'Wallpaper', hue: 0, sat: 0 },
  { id: 'ocean', name: 'Ocean', hue: 208, sat: 48, accent: 'blue' },
  { id: 'lavender', name: 'Lavender', hue: 262, sat: 42, accent: 'purple' },
  { id: 'rose', name: 'Rose', hue: 338, sat: 46, accent: 'pink' },
  { id: 'sunset', name: 'Sunset', hue: 18, sat: 56, accent: 'orange' },
  { id: 'sand', name: 'Sand', hue: 38, sat: 34, accent: 'yellow' },
  { id: 'forest', name: 'Forest', hue: 135, sat: 28, accent: 'green' },
  { id: 'mint', name: 'Mint', hue: 168, sat: 38, accent: 'green' },
  { id: 'slate', name: 'Slate', hue: 218, sat: 14, accent: 'graphite' },
  { id: 'custom', name: 'Custom', hue: 0, sat: 0 },
];

/** Accent hex for the resolved appearance (blue is brighter on dark). */
export function accentHex(accent: Accent, mode: 'light' | 'dark'): string {
  if (accent === 'blue' && mode === 'dark') return '#0a84ff';
  return ACCENTS[accent] ?? ACCENTS.blue;
}

export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

/** Hue (0–360), saturation and lightness (0–100) of a hex colour. */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: Math.round(h * 60), s: s * 100, l: l * 100 };
}

/** Mixes two hex colours; t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

/** Every token a theme may set, so switching themes can clear them all. */
export const THEME_TOKENS = [
  '--text',
  '--text-2',
  '--text-3',
  '--window-bg',
  '--window-bg-2',
  '--window-bg-3',
  '--toolbar-bg',
  '--titlebar-bg',
  '--titlebar-bg-inactive',
  '--separator',
  '--separator-strong',
  '--hover',
  '--pressed',
  '--selection-inactive',
  '--control-bg',
  '--control-bg-2',
  '--control-border',
  '--field-bg',
  '--stripe',
  '--sidebar-bg',
  '--menu-bg',
  '--menu-border',
  '--popover-bg',
  '--panel-bg',
  '--tile-bg',
  '--hud-bg',
  '--window-border',
  '--dock-bg',
  '--dock-outline',
] as const;

export interface ThemeInput {
  theme: ThemeId;
  mode: 'light' | 'dark';
  /** 0–100; 50 is the theme as designed, 100 doubles its saturation. */
  strength: number;
  /** Colour for the Custom theme. */
  customColor: string;
  /** Average colour of the current wallpaper, for the Wallpaper theme. */
  wallpaperColor?: string;
  reduceTransparency: boolean;
  increaseContrast: boolean;
}

/** Hue and saturation the given theme uses, or null for the neutral default. */
export function themeTint(input: Pick<ThemeInput, 'theme' | 'customColor' | 'wallpaperColor'>): { hue: number; sat: number } | null {
  if (input.theme === 'default') return null;
  if (input.theme === 'custom' || input.theme === 'wallpaper') {
    const hex = input.theme === 'custom' ? input.customColor : input.wallpaperColor;
    if (!hex) return null;
    const { h, s } = hexToHsl(hex);
    // Pale or grey picks still get a hint of colour; vivid ones are tamed.
    return { hue: h, sat: Math.max(6, Math.min(52, s * 0.6)) };
  }
  const def = THEMES.find((t) => t.id === input.theme);
  return def ? { hue: def.hue, sat: def.sat } : null;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * CSS custom properties for a theme. An empty object means "use the
 * stylesheet defaults". Inline properties on :root take precedence over the
 * stylesheet, so Reduce transparency is handled here too.
 */
export function buildThemeTokens(input: ThemeInput): Record<string, string> {
  const out: Record<string, string> = {};
  const tint = themeTint(input);
  const dark = input.mode === 'dark';
  const solid = input.reduceTransparency;

  if (tint) {
    const h = tint.hue;
    const S = Math.min(90, tint.sat * (Math.max(0, Math.min(100, input.strength)) / 50));
    /** A surface: lightness l, opacity a (ignored when solid), saturation scale k. */
    const c = (l: number, a = 1, k = 1) => {
      const base = `hsl(${h} ${r1(S * k)}% ${r1(l)}%`;
      return a >= 1 || solid ? `${base})` : `${base} / ${a})`;
    };
    /** A translucent overlay (hover, separators): never made solid. */
    const o = (l: number, a: number, k = 1) => `hsl(${h} ${r1(S * k)}% ${l}% / ${a})`;

    if (!dark) {
      Object.assign(out, {
        '--text': o(9, 0.88, 0.35),
        '--text-2': o(18, 0.55, 0.3),
        '--text-3': o(20, 0.3, 0.3),
        '--window-bg': c(98.6, 1, 0.7),
        '--window-bg-2': c(96),
        '--window-bg-3': c(92.4),
        '--toolbar-bg': c(95, 0.92),
        '--titlebar-bg': c(90.6),
        '--titlebar-bg-inactive': c(95.2),
        '--separator': o(18, 0.11, 0.6),
        '--separator-strong': o(15, 0.18, 0.6),
        '--hover': o(28, 0.065),
        '--pressed': o(26, 0.12),
        '--selection-inactive': o(28, 0.1),
        '--control-bg': c(99.6, 1, 0.5),
        '--control-bg-2': o(30, 0.075),
        '--control-border': o(20, 0.14, 0.6),
        '--field-bg': o(30, 0.065),
        '--stripe': o(30, 0.035),
        '--sidebar-bg': c(90, 0.78),
        '--menu-bg': c(94.5, 0.78),
        '--popover-bg': c(96, 0.82),
        '--panel-bg': c(94, 0.62),
        '--tile-bg': c(99, 0.55),
        '--hud-bg': c(99, 0.62),
        '--dock-bg': c(96, 0.36),
      });
    } else {
      Object.assign(out, {
        '--text': o(97, 0.9, 0.3),
        '--text-2': o(90, 0.56, 0.25),
        '--text-3': o(88, 0.27, 0.25),
        '--window-bg': c(12, 1, 0.75),
        '--window-bg-2': c(15),
        '--window-bg-3': c(19.5),
        '--toolbar-bg': c(15.5, 0.92),
        '--titlebar-bg': c(19.5),
        '--titlebar-bg-inactive': c(15.5),
        '--separator': o(85, 0.1, 0.6),
        '--separator-strong': o(4, 0.55),
        '--hover': o(85, 0.065),
        '--pressed': o(85, 0.13),
        '--selection-inactive': o(85, 0.11),
        '--control-bg': o(80, 0.13),
        '--control-bg-2': o(80, 0.085),
        '--control-border': o(85, 0.11),
        '--field-bg': o(80, 0.085),
        '--stripe': o(85, 0.035),
        '--sidebar-bg': c(17, 0.72),
        '--menu-bg': c(15.5, 0.74),
        '--menu-border': o(85, 0.15),
        '--popover-bg': c(16.5, 0.82),
        '--panel-bg': c(11, 0.56),
        '--tile-bg': c(25, 0.5),
        '--hud-bg': c(12, 0.62),
        '--dock-bg': c(15, 0.38),
      });
    }
  }

  if (input.increaseContrast) {
    // Like the Mac setting: firmer edges, darker secondary text, outlined controls.
    Object.assign(
      out,
      dark
        ? {
            '--text': 'rgba(255, 255, 255, 0.98)',
            '--text-2': 'rgba(255, 255, 255, 0.75)',
            '--separator': 'rgba(255, 255, 255, 0.32)',
            '--control-border': 'rgba(255, 255, 255, 0.45)',
            '--window-border': 'rgba(255, 255, 255, 0.5)',
            '--menu-border': 'rgba(255, 255, 255, 0.5)',
            '--dock-outline': 'rgba(255, 255, 255, 0.5)',
          }
        : {
            '--text': 'rgba(0, 0, 0, 0.96)',
            '--text-2': 'rgba(0, 0, 0, 0.72)',
            '--separator': 'rgba(0, 0, 0, 0.35)',
            '--control-border': 'rgba(0, 0, 0, 0.5)',
            '--window-border': 'rgba(0, 0, 0, 0.6)',
            '--menu-border': 'rgba(0, 0, 0, 0.5)',
            '--dock-outline': 'rgba(0, 0, 0, 0.45)',
          },
    );
  }
  return out;
}

/** Representative colours for a theme's preview thumbnail. */
export function themeSwatch(input: Omit<ThemeInput, 'reduceTransparency' | 'increaseContrast'>) {
  const tokens = buildThemeTokens({ ...input, reduceTransparency: true, increaseContrast: false });
  const dark = input.mode === 'dark';
  return {
    window: tokens['--window-bg'] ?? (dark ? '#1e1e1e' : '#ffffff'),
    sidebar: tokens['--sidebar-bg'] ?? (dark ? '#2b2b2e' : '#e8e8ed'),
    bar: tokens['--titlebar-bg'] ?? (dark ? '#333335' : '#e9e9e9'),
    text: dark ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.3)',
  };
}
