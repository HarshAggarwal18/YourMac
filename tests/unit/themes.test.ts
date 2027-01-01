import { describe, expect, it } from 'vitest';
import { buildThemeTokens, hexToHsl, mix, THEME_TOKENS, THEMES, themeTint, type ThemeInput } from '../../src/system/themes';

const base: ThemeInput = {
  theme: 'default',
  mode: 'light',
  strength: 50,
  customColor: '#5b8def',
  wallpaperColor: undefined,
  reduceTransparency: false,
  increaseContrast: false,
};

describe('colour helpers', () => {
  it('converts hex to hsl', () => {
    expect(hexToHsl('#ff0000')).toMatchObject({ h: 0, s: 100, l: 50 });
    expect(hexToHsl('#00ff00').h).toBe(120);
    expect(hexToHsl('#808080').s).toBe(0);
  });
  it('mixes colours', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#ff0000', '#0000ff', 0)).toBe('#ff0000');
  });
});

describe('buildThemeTokens', () => {
  it('leaves the stylesheet alone for the default theme', () => {
    expect(buildThemeTokens(base)).toEqual({});
  });

  it('tints every surface with the theme hue in both appearances', () => {
    for (const mode of ['light', 'dark'] as const) {
      const t = buildThemeTokens({ ...base, theme: 'forest', mode });
      expect(t['--window-bg']).toMatch(/^hsl\(135 /);
      expect(t['--sidebar-bg']).toMatch(/\/ 0\.\d+\)$/);
      for (const k of Object.keys(t)) expect(THEME_TOKENS).toContain(k);
    }
  });

  it('makes surfaces solid with Reduce transparency', () => {
    const t = buildThemeTokens({ ...base, theme: 'ocean', reduceTransparency: true });
    for (const k of ['--window-bg', '--sidebar-bg', '--menu-bg', '--dock-bg', '--panel-bg']) expect(t[k]).not.toContain('/');
  });

  it('scales saturation with the strength slider', () => {
    const sat = (theme: ThemeInput['theme'], strength: number) =>
      Number(/hsl\(\d+ ([\d.]+)%/.exec(buildThemeTokens({ ...base, theme, strength })['--window-bg-2'])![1]);
    expect(sat('slate', 0)).toBe(0);
    expect(sat('slate', 100)).toBeCloseTo(sat('slate', 50) * 2, 1);
    // Capped so a vivid theme at full strength stays usable.
    expect(sat('sunset', 100)).toBe(90);
  });

  it('uses the custom colour and the wallpaper colour', () => {
    const hue = (hex: string) => new RegExp(`^hsl\\(${hexToHsl(hex).h} `);
    expect(hexToHsl('#12a36b').h).toBe(157);
    expect(buildThemeTokens({ ...base, theme: 'custom', customColor: '#12a36b' })['--window-bg']).toMatch(hue('#12a36b'));
    expect(buildThemeTokens({ ...base, theme: 'wallpaper', wallpaperColor: '#2aa1d6' })['--window-bg']).toMatch(hue('#2aa1d6'));
    // No wallpaper colour yet: fall back to the neutral look rather than guess.
    expect(buildThemeTokens({ ...base, theme: 'wallpaper' })).toEqual({});
  });

  it('gives grey picks a hint of colour and tames vivid ones', () => {
    expect(themeTint({ theme: 'custom', customColor: '#777777' })!.sat).toBe(6);
    expect(themeTint({ theme: 'custom', customColor: '#ff0000' })!.sat).toBeLessThanOrEqual(52);
  });

  it('strengthens edges and text with Increase contrast, even without a theme', () => {
    const t = buildThemeTokens({ ...base, increaseContrast: true });
    expect(t['--separator']).toBe('rgba(0, 0, 0, 0.35)');
    expect(t['--text-2']).toBe('rgba(0, 0, 0, 0.72)');
  });

  it('has unique theme ids', () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
  });
});
