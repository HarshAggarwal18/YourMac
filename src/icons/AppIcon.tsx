import { useId, useState, type ReactNode } from 'react';
import { useAccentHex, useTheme } from '../shell/theme';
import { useSettings } from '../system/settings';
import { hexToHsl, mix, type IconStyle } from '../system/themes';
import { useIconOverride } from './custom/store';
import { builtinSubject, primaryKey, type IconSubject } from './custom/subject';
import { fullIconPlacement, iconFitOf, parseIconMeta, placeContent, type IconBox, type IconFit, type IconMeta } from './iconFit';
import { gear, LOGO_PATH, TILE } from './shapes';

/**
 * Original icon artwork in the visual language of current desktop icons:
 * squircle tile, gentle gradient, drop shadow and a fine edge highlight.
 * No third-party artwork is used.
 */

interface Def {
  bg: [string, string] | null;
  angle?: number;
  glyph: (id: (s: string) => string) => ReactNode;
  defs?: (id: (s: string) => string) => ReactNode;
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const ICONS: Record<string, Def> = {
  finder: {
    bg: ['#6fd3ff', '#1677ff'],
    glyph: () => (
      <g>
        <rect x="22" y="28" width="56" height="42" rx="6" fill="#fff" />
        <rect x="22" y="28" width="18" height="42" rx="6" fill="#d7ecff" />
        <rect x="34" y="28" width="6" height="42" fill="#d7ecff" />
        <rect x="22" y="28" width="56" height="8" rx="4" fill="#eef6ff" />
        <circle cx="27" cy="32" r="1.6" fill="#ff5f57" />
        <circle cx="32" cy="32" r="1.6" fill="#febc2e" />
        <circle cx="37" cy="32" r="1.6" fill="#28c840" />
        <rect x="25" y="41" width="11" height="3" rx="1.5" fill="#7fb9f5" />
        <rect x="25" y="47" width="9" height="3" rx="1.5" fill="#a9d0f8" />
        <rect x="25" y="53" width="10" height="3" rx="1.5" fill="#a9d0f8" />
        <rect x="45" y="42" width="11" height="9" rx="2" fill="#5aa9f7" />
        <rect x="60" y="42" width="11" height="9" rx="2" fill="#78bdf9" />
        <rect x="45" y="55" width="11" height="9" rx="2" fill="#78bdf9" />
        <rect x="60" y="55" width="11" height="9" rx="2" fill="#5aa9f7" />
      </g>
    ),
  },
  launchpad: {
    bg: ['#8e8e93', '#3a3a3c'],
    glyph: () => {
      const colors = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#748ffc', '#da77f2', '#f783ac'];
      return (
        <g>
          {colors.map((c, i) => (
            <rect key={i} x={27 + (i % 3) * 16} y={26 + Math.floor(i / 3) * 16} width="12" height="12" rx="3.5" fill={c} />
          ))}
        </g>
      );
    },
  },
  mission: {
    bg: ['#5b6cff', '#2a2f8f'],
    glyph: () => (
      <g fill="#fff">
        <rect x="21" y="25" width="25" height="17" rx="3" opacity=".75" />
        <rect x="54" y="25" width="25" height="17" rx="3" opacity=".75" />
        <rect x="27" y="48" width="46" height="26" rx="4" />
        <rect x="27" y="48" width="46" height="6" rx="3" fill="#c8ceff" />
      </g>
    ),
  },
  browser: {
    bg: ['#5fd4ff', '#0b63d6'],
    glyph: () => (
      <g fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round">
        <circle cx="50" cy="49" r="25" />
        <ellipse cx="50" cy="49" rx="11" ry="25" />
        <path d="M25.5 49h49M29 36h42M29 62h42" strokeWidth="2.5" />
        <circle cx="70" cy="31" r="5" fill="#ffd43b" stroke="none" />
      </g>
    ),
  },
  notes: {
    bg: ['#ffffff', '#ececec'],
    glyph: (id) => (
      <g>
        <rect x="5" y="5" width="90" height="25" fill={`url(#${id('top')})`} />
        <path d="M14 30h72" stroke="#b8860b" strokeWidth="1.6" strokeDasharray="1.6 2.6" />
        {[42, 52, 62, 72].map((y) => (
          <path key={y} d={`M20 ${y}h60`} stroke="#c8c8cc" strokeWidth="1.6" />
        ))}
      </g>
    ),
    defs: (id) => (
      <linearGradient id={id('top')} x2="0" y2="1">
        <stop offset="0" stopColor="#ffe066" />
        <stop offset="1" stopColor="#fcc419" />
      </linearGradient>
    ),
  },
  calendar: {
    bg: ['#ffffff', '#efefef'],
    glyph: () => {
      const d = new Date();
      return (
        <g fontFamily="var(--font-ui)" textAnchor="middle">
          <text x="50" y="33" fontSize="12.5" fontWeight="600" fill="#ff3b30" letterSpacing=".5">
            {WEEKDAYS[d.getDay()]}
          </text>
          <text x="50" y="72" fontSize="40" fontWeight="400" fill="#1d1d1f" letterSpacing="-1.5">
            {d.getDate()}
          </text>
        </g>
      );
    },
  },
  reminders: {
    bg: ['#ffffff', '#ededed'],
    glyph: () => (
      <g>
        {[
          ['#0a84ff', 32],
          ['#ff3b30', 49],
          ['#ff9f0a', 66],
        ].map(([c, y]) => (
          <g key={y as number}>
            <circle cx="30" cy={y as number} r="5.5" fill="none" stroke={c as string} strokeWidth="2.4" />
            <circle cx="30" cy={y as number} r="2.6" fill={c as string} />
            <rect x="41" y={(y as number) - 1.5} width="32" height="3" rx="1.5" fill="#c7c7cc" />
          </g>
        ))}
      </g>
    ),
  },
  music: {
    bg: ['#a06bff', '#2b8cff'],
    glyph: () => (
      <g fill="#fff">
        <path d="M41 30l28-6v34" fill="none" stroke="#fff" strokeWidth="4.2" strokeLinejoin="round" />
        <path d="M41 30v32" stroke="#fff" strokeWidth="4.2" />
        <ellipse cx="35.5" cy="63" rx="7.5" ry="6" />
        <ellipse cx="63.5" cy="59" rx="7.5" ry="6" />
      </g>
    ),
  },
  terminal: {
    bg: ['#3a3a3c', '#111'],
    glyph: () => (
      <g>
        <rect x="18" y="24" width="64" height="50" rx="6" fill="#1c1c1e" stroke="#5a5a5e" strokeWidth="1" />
        <path d="M27 40l9 7-9 7" fill="none" stroke="#e5e5e7" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M40 57h14" stroke="#e5e5e7" strokeWidth="3.4" strokeLinecap="round" />
      </g>
    ),
  },
  calculator: {
    bg: ['#5a5a5e', '#232325'],
    glyph: () => (
      <g>
        <rect x="22" y="20" width="56" height="16" rx="4" fill="#111" />
        <text x="73" y="32" fontSize="11" textAnchor="end" fill="#fff" fontFamily="var(--font-ui)">
          42
        </text>
        {Array.from({ length: 12 }, (_, i) => {
          const col = i % 4;
          const row = Math.floor(i / 4);
          const fill = col === 3 ? '#ff9f0a' : row === 0 ? '#a5a5a5' : '#7a7a7e';
          return <rect key={i} x={22 + col * 14.5} y={41 + row * 13} width="12" height="10.5" rx="5.25" fill={fill} />;
        })}
      </g>
    ),
  },
  camera: {
    bg: ['#ff6b6b', '#c2255c'],
    glyph: () => (
      <g>
        <rect x="18" y="32" width="64" height="40" rx="8" fill="#fff" />
        <rect x="38" y="25" width="24" height="10" rx="3" fill="#fff" />
        <circle cx="50" cy="52" r="14" fill="#2b2b2e" />
        <circle cx="50" cy="52" r="9" fill="#3d5afe" />
        <circle cx="50" cy="52" r="4.5" fill="#101433" />
        <circle cx="46.5" cy="48.5" r="2.2" fill="#fff" opacity=".8" />
        <circle cx="72" cy="40" r="2.6" fill="#ff6b6b" />
      </g>
    ),
  },
  settings: {
    bg: ['#d8d8dd', '#8e8e93'],
    glyph: () => (
      <g>
        <path d={gear(50, 49, 29, 23.5, 12, 8)} fill="#3a3a3c" fillRule="evenodd" />
        <circle cx="50" cy="49" r="17" fill="none" stroke="#8e8e93" strokeWidth="2" />
        <path d={gear(50, 49, 13, 10, 8, 4)} fill="#636366" fillRule="evenodd" />
      </g>
    ),
  },
  textedit: {
    bg: ['#f4f4f6', '#d9d9de'],
    glyph: () => (
      <g>
        <path d="M27 20h34l12 12v46H27z" fill="#fff" stroke="#c7c7cc" strokeWidth="1" />
        <path d="M61 20v12h12" fill="#e9e9ee" stroke="#c7c7cc" strokeWidth="1" />
        {[38, 45, 52, 59, 66].map((y, i) => (
          <rect key={y} x="33" y={y} width={i === 4 ? 20 : 32} height="2.4" rx="1.2" fill="#b0b0b8" />
        ))}
        <g transform="rotate(38 66 58)">
          <rect x="62" y="28" width="8" height="36" rx="1.5" fill="#ffb02e" />
          <rect x="62" y="28" width="8" height="5" rx="1.5" fill="#ff6b6b" />
          <path d="M62 64l4 8 4-8z" fill="#f1d3a7" />
          <path d="M65 69.5l1 2.5 1-2.5z" fill="#333" />
        </g>
      </g>
    ),
  },
  preview: {
    bg: ['#ffffff', '#e5e5ea'],
    glyph: (id) => (
      <g>
        <rect x="24" y="22" width="48" height="38" rx="3" fill="#fff" stroke="#c7c7cc" transform="rotate(-8 48 41)" />
        <g transform="rotate(4 52 50)">
          <rect x="26" y="30" width="50" height="40" rx="3" fill="#fff" stroke="#c7c7cc" />
          <rect x="30" y="34" width="42" height="29" fill={`url(#${id('sky')})`} />
          <path d="M30 63l12-13 9 8 7-6 14 11z" fill="#34c759" />
          <circle cx="62" cy="41" r="4" fill="#ffd43b" />
        </g>
        <circle cx="66" cy="64" r="9" fill="rgba(255,255,255,.6)" stroke="#636366" strokeWidth="3" />
        <path d="M72.5 70.5l7 7" stroke="#636366" strokeWidth="4.5" strokeLinecap="round" />
      </g>
    ),
    defs: (id) => (
      <linearGradient id={id('sky')} x2="0" y2="1">
        <stop offset="0" stopColor="#4dabf7" />
        <stop offset="1" stopColor="#d0ebff" />
      </linearGradient>
    ),
  },
  clock: {
    bg: ['#2c2c2e', '#000'],
    glyph: () => (
      <g>
        <circle cx="50" cy="49" r="30" fill="#fff" />
        {Array.from({ length: 12 }, (_, i) => (
          <rect key={i} x="49.2" y="21.5" width="1.6" height={i % 3 === 0 ? 6 : 3.5} fill="#1c1c1e" transform={`rotate(${i * 30} 50 49)`} />
        ))}
        <path d="M50 49V32" stroke="#1c1c1e" strokeWidth="3" strokeLinecap="round" transform="rotate(-60 50 49)" />
        <path d="M50 49V27" stroke="#1c1c1e" strokeWidth="2.4" strokeLinecap="round" transform="rotate(60 50 49)" />
        <path d="M50 55V24" stroke="#ff9f0a" strokeWidth="1.2" strokeLinecap="round" transform="rotate(160 50 49)" />
        <circle cx="50" cy="49" r="2.2" fill="#ff9f0a" />
      </g>
    ),
  },
  activity: {
    bg: ['#2c2c2e', '#0a0a0a'],
    glyph: () => (
      <g>
        <rect x="18" y="24" width="64" height="50" rx="5" fill="#000" stroke="#3a3a3c" />
        {[36, 48, 60].map((y) => (
          <path key={y} d={`M18 ${y}h64`} stroke="#1f3d1f" strokeWidth="1" />
        ))}
        {[34, 50, 66].map((x) => (
          <path key={x} d={`M${x} 24v50`} stroke="#1f3d1f" strokeWidth="1" />
        ))}
        <path d="M20 58l9 0 5-16 7 26 7-34 6 30 5-12 5 6h16" fill="none" stroke="#32d74b" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" />
      </g>
    ),
  },
  about: {
    bg: ['#7f7fff', '#3a2bd6'],
    glyph: () => <path d={LOGO_PATH} fill="#fff" transform="translate(25 22) scale(.5)" />,
  },
  trash: {
    bg: null,
    glyph: (id) => <TrashGlyph id={id} full={false} />,
  },
  'trash-full': {
    bg: null,
    glyph: (id) => <TrashGlyph id={id} full />,
  },
  downloads: {
    bg: null,
    glyph: (id) => <FolderGlyph id={id} symbol="downloads" />,
  },
  folder: {
    bg: null,
    glyph: (id) => <FolderGlyph id={id} />,
  },
  drive: {
    bg: null,
    glyph: () => (
      <g>
        <rect x="14" y="36" width="72" height="30" rx="6" fill="#d1d1d6" stroke="#8e8e93" />
        <rect x="14" y="56" width="72" height="10" rx="4" fill="#aeaeb2" />
        <circle cx="76" cy="51" r="2" fill="#34c759" />
        <rect x="22" y="44" width="34" height="3" rx="1.5" fill="#8e8e93" />
      </g>
    ),
  },
};

function TrashGlyph({ id, full }: { id: (s: string) => string; full: boolean }) {
  return (
    <g>
      <defs>
        <linearGradient id={id('can')} x1="0" x2="1">
          <stop offset="0" stopColor="#c9ccd3" stopOpacity=".95" />
          <stop offset=".5" stopColor="#f4f5f7" stopOpacity=".95" />
          <stop offset="1" stopColor="#b7bac2" stopOpacity=".95" />
        </linearGradient>
      </defs>
      {full && (
        <g>
          <path d="M30 30l12-10 9 8 10-9 10 12z" fill="#fff" stroke="#c7c7cc" />
          <path d="M36 26l18-6 10 12z" fill="#e5e5ea" />
        </g>
      )}
      <path d="M24 26h52l-5 60c-.4 4-3 6-7 6H36c-4 0-6.6-2-7-6z" fill={`url(#${id('can')})`} stroke="#9a9ea8" strokeWidth=".8" />
      {[33, 41, 50, 59, 67].map((x, i) => (
        <path key={x} d={`M${x} 32L${x + (i - 2) * 0.8} 86`} stroke="#9ea2ab" strokeWidth="1.6" opacity=".7" />
      ))}
      <ellipse cx="50" cy="26" rx="27" ry="4.5" fill="#e9eaee" stroke="#9a9ea8" strokeWidth=".8" />
      <ellipse cx="50" cy="26" rx="23" ry="2.8" fill="#7d818b" opacity=".35" />
    </g>
  );
}

const FOLDER_SYMBOLS: Record<string, ReactNode> = {
  downloads: <path d="M50 46v18m-8-7l8 8 8-8" fill="none" stroke="#1d6fc4" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />,
  documents: (
    <g fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinejoin="round">
      <path d="M43 45h10l5 5v15H43z" />
      <path d="M53 45v5h5" />
    </g>
  ),
  desktop: (
    <g fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinejoin="round">
      <rect x="39" y="45" width="22" height="15" rx="2" />
      <path d="M46 66h8M50 60v6" strokeLinecap="round" />
    </g>
  ),
  pictures: (
    <g fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinejoin="round">
      <rect x="39" y="45" width="22" height="18" rx="2" />
      <path d="M40 61l7-7 5 5 3-3 6 6" />
    </g>
  ),
  music: (
    <g fill="#1d6fc4" stroke="#1d6fc4" strokeWidth="2.4">
      <path d="M45.5 47l12-3v14M45.5 47v15" fill="none" strokeLinejoin="round" />
      <ellipse cx="43" cy="62" rx="3" ry="2.4" stroke="none" />
      <ellipse cx="55" cy="58" rx="3" ry="2.4" stroke="none" />
    </g>
  ),
  movies: (
    <g fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinejoin="round">
      <rect x="39" y="46" width="22" height="16" rx="2" />
      <path d="M45 46v16M55 46v16" />
    </g>
  ),
  applications: (
    <g fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinecap="round">
      <path d="M41 64l9-19 9 19M44 58h12" />
    </g>
  ),
  home: <path d="M40 55l10-9 10 9v9H40z" fill="none" stroke="#1d6fc4" strokeWidth="2.6" strokeLinejoin="round" />,
};

function FolderGlyph({ id, symbol }: { id: (s: string) => string; symbol?: string }) {
  return (
    <g>
      <defs>
        <linearGradient id={id('back')} x2="0" y2="1">
          <stop offset="0" stopColor="#5fb3f3" />
          <stop offset="1" stopColor="#3d9be9" />
        </linearGradient>
        <linearGradient id={id('front')} x2="0" y2="1">
          <stop offset="0" stopColor="#8fd0fb" />
          <stop offset="1" stopColor="#62b7f6" />
        </linearGradient>
      </defs>
      <path d="M12 30c0-3.3 2.7-6 6-6h20c2 0 3.6 1 4.8 2.6L46 31h36c3.3 0 6 2.7 6 6v40c0 3.3-2.7 6-6 6H18c-3.3 0-6-2.7-6-6z" fill={`url(#${id('back')})`} />
      <rect x="12" y="36" width="76" height="47" rx="6" fill={`url(#${id('front')})`} />
      <path d="M12 42c0-3.3 2.7-6 6-6h64c3.3 0 6 2.7 6 6" fill="none" stroke="#c4e6ff" strokeWidth="1" opacity=".9" />
      {symbol && <g opacity=".75">{FOLDER_SYMBOLS[symbol]}</g>}
    </g>
  );
}

/**
 * Icon & widget style, as on a current Mac: Default, Dark (dark tile),
 * Clear (frosted glass, monochrome glyph) or Tinted (accent coloured).
 */
interface Look {
  style: IconStyle;
  mode: 'light' | 'dark';
  accent: string;
}

function useLook(override?: IconStyle): Look {
  const style = useSettings((s) => s.iconStyle);
  return { style: override ?? style, mode: useTheme(), accent: useAccentHex() };
}

/** True for icons drawn on a white or very light tile. */
const isLightTile = (bg: [string, string]) => hexToHsl(bg[0]).l > 80 && hexToHsl(bg[1]).l > 70;

/** Tile gradient, tile opacity and glyph treatment for a look. */
function lookPaint(look: Look, bg: [string, string]) {
  const { style, mode, accent } = look;
  const light = isLightTile(bg);
  // Light-tile glyphs are flipped first so their dark details carry the shape.
  const mono = light ? 'invmono' : 'mono';
  if (style === 'dark') {
    const top = light ? '#3a3a3c' : mix(bg[0], '#1c1c1e', 0.72);
    return { tile: [top, mix(bg[1], '#050506', 0.9)] as [string, string], opacity: [1, 1], glyph: light ? 'invert' : undefined, mono: undefined };
  }
  if (style === 'clear') {
    return mode === 'dark'
      ? { tile: ['#ffffff', '#ffffff'] as [string, string], opacity: [0.2, 0.07], glyph: mono, mono: '#f2f2f7' }
      : { tile: ['#ffffff', '#ffffff'] as [string, string], opacity: [0.58, 0.3], glyph: mono, mono: '#3a3a3c' };
  }
  if (style === 'tinted') {
    return mode === 'dark'
      ? { tile: [mix(accent, '#000000', 0.58), mix(accent, '#000000', 0.8)] as [string, string], opacity: [1, 1], glyph: mono, mono: mix(accent, '#ffffff', 0.35) }
      : { tile: [mix(accent, '#ffffff', 0.28), mix(accent, '#000000', 0.12)] as [string, string], opacity: [1, 1], glyph: mono, mono: '#ffffff' };
  }
  return { tile: bg, opacity: [1, 1], glyph: undefined, mono: undefined };
}

/** SVG filters that recolour a glyph for the Dark, Clear and Tinted looks. */
function GlyphFilters({ pid, mono }: { pid: (s: string) => string; mono?: string }) {
  const [r, g, b] = mono ? [1, 3, 5].map((i) => parseInt(mono.slice(i, i + 2), 16) / 255) : [1, 1, 1];
  const flip = (
    <feComponentTransfer>
      <feFuncR type="table" tableValues="0.94 0.08" />
      <feFuncG type="table" tableValues="0.94 0.08" />
      <feFuncB type="table" tableValues="0.94 0.08" />
    </feComponentTransfer>
  );
  return (
    <>
      {/* Lightness flip that keeps hues: for light icons on a dark tile. */}
      <filter id={pid('invert')} colorInterpolationFilters="sRGB">
        {flip}
        <feColorMatrix type="hueRotate" values="180" />
      </filter>
      {/* One colour; brighter parts of the glyph are more opaque. */}
      <filter id={pid('mono')} colorInterpolationFilters="sRGB">
        <feColorMatrix type="matrix" values={`0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0.22 0.42 0.08 0.3 0`} />
      </filter>
      <filter id={pid('invmono')} colorInterpolationFilters="sRGB">
        {flip}
        <feColorMatrix type="matrix" values={`0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0.26 0.52 0.1 0.08 0`} />
      </filter>
    </>
  );
}

/**
 * A YourMac app's icon: your own icon or an icon pack's when there is one
 * (src/icons/custom), else the drawn artwork. `custom={false}` always draws
 * the artwork (the look previews in Settings).
 */
export function AppIcon({ id, size = 64, className, look, custom }: { id: string; size?: number; className?: string; look?: IconStyle; custom?: boolean }) {
  // The choice happens here, in a thin wrapper, so hooks below never change order.
  const r = useIconOverride(custom === false ? null : builtinSubject(id));
  const [bad, setBad] = useState<string | null>(null);
  if (r && r.src !== bad) {
    return <NativeIconBody src={r.src} meta={r.meta} custom follow={r.follow} size={size} className={className} onFail={() => setBad(r.src)} iconKey={`app:${id}`} />;
  }
  return <DrawnAppIcon id={id} size={size} className={className} look={look} />;
}

function DrawnAppIcon({ id, size = 64, className, look: lookOverride }: { id: string; size?: number; className?: string; look?: IconStyle }) {
  const uid = useId().replace(/:/g, '');
  const pid = (s: string) => `${uid}-${s}`;
  const def = ICONS[id] ?? ICONS.about;
  const angle = def.angle ?? 0;
  const look = useLook(lookOverride);
  const paint = def.bg ? lookPaint(look, def.bg) : null;
  const glyphOnly = !def.bg && (look.style === 'clear' || look.style === 'tinted');
  const mono = paint?.mono ?? (glyphOnly ? (look.style === 'tinted' ? look.accent : look.mode === 'dark' ? '#f2f2f7' : '#3a3a3c') : undefined);
  const glyphFilter = paint?.glyph ?? (glyphOnly ? 'mono' : undefined);
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block', overflow: 'visible' }} data-look={look.style}>
      <defs>
        {paint && (
          <linearGradient id={pid('bg')} x1="0" y1="0" x2="0" y2="1" gradientTransform={`rotate(${angle} .5 .5)`}>
            <stop offset="0" stopColor={paint.tile[0]} stopOpacity={paint.opacity[0]} />
            <stop offset="1" stopColor={paint.tile[1]} stopOpacity={paint.opacity[1]} />
          </linearGradient>
        )}
        <clipPath id={pid('clip')}>
          <path d={TILE} />
        </clipPath>
        <filter id={pid('shadow')} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="1.6" stdDeviation="1.6" floodColor="#000" floodOpacity={look.style === 'clear' ? 0.16 : 0.28} />
        </filter>
        {glyphFilter && <GlyphFilters pid={pid} mono={mono} />}
        {def.defs?.(pid)}
      </defs>
      {paint ? (
        <>
          <path d={TILE} fill={`url(#${pid('bg')})`} filter={`url(#${pid('shadow')})`} />
          <g clipPath={`url(#${pid('clip')})`}>
            <g filter={glyphFilter ? `url(#${pid(glyphFilter)})` : undefined}>{def.glyph(pid)}</g>
          </g>
          <path d={TILE} fill="none" stroke={look.style === 'clear' ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.35)'} strokeWidth={look.style === 'clear' ? 0.9 : 0.6} />
          <path d={TILE} fill="none" stroke="rgba(0,0,0,.12)" strokeWidth=".4" />
        </>
      ) : (
        <g filter={`url(#${pid('shadow')})`}>
          <g filter={glyphFilter ? `url(#${pid(glyphFilter)})` : undefined}>{def.glyph(pid)}</g>
        </g>
      )}
    </svg>
  );
}

export function FolderIcon({ size = 64, symbol }: { size?: number; symbol?: string }) {
  const uid = useId().replace(/:/g, '');
  const pid = (s: string) => `${uid}-${s}`;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block' }}>
      <defs>
        <filter id={pid('shadow')} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="1" stdDeviation="1.2" floodColor="#000" floodOpacity=".22" />
        </filter>
      </defs>
      <g filter={`url(#${pid('shadow')})`}>
        <FolderGlyph id={pid} symbol={symbol} />
      </g>
    </svg>
  );
}

const EXT_COLORS: Record<string, string> = {
  md: '#6e6e73',
  txt: '#6e6e73',
  json: '#bf5af2',
  js: '#e0a800',
  ts: '#3178c6',
  html: '#e34f26',
  css: '#2965f1',
  pdf: '#e5484d',
  zip: '#8e8e93',
  mp3: '#ff375f',
  wav: '#ff375f',
  m4a: '#ff375f',
  mp4: '#5e5ce6',
  exe: '#0a84ff',
};

export function FileIcon({ size = 64, ext = '' }: { size?: number; ext?: string }) {
  const uid = useId().replace(/:/g, '');
  const color = EXT_COLORS[ext] ?? '#8e8e93';
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block' }}>
      <defs>
        <filter id={`${uid}s`} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="1" stdDeviation="1.2" floodColor="#000" floodOpacity=".2" />
        </filter>
      </defs>
      <g filter={`url(#${uid}s)`}>
        <path d="M24 8h36l18 18v62c0 2.2-1.8 4-4 4H24c-2.2 0-4-1.8-4-4V12c0-2.2 1.8-4 4-4z" fill="#fff" />
        <path d="M60 8v14c0 2.2 1.8 4 4 4h14" fill="#e8e8ed" />
      </g>
      {ext !== 'txt' && ext !== 'md' && ext ? (
        <text x="49" y="78" textAnchor="middle" fontSize={ext.length > 3 ? 11 : 13} fontWeight="700" fill={color} fontFamily="var(--font-ui)">
          {ext.toUpperCase()}
        </text>
      ) : (
        [36, 44, 52, 60, 68].map((y, i) => <rect key={y} x="30" y={y} width={i === 4 ? 22 : 38} height="2.6" rx="1.3" fill="#c7c7cc" />)
      )}
    </svg>
  );
}

/** The squircle tile's bounding box in the 100-unit icon space (TILE = squircle(50, 49, 41)). */
const TILE_BOX = { x: 9, y: 8, width: 82, height: 82 };

/**
 * A Windows (or Linux) app's own icon, drawn the way a Mac draws app icons
 * (see src/icons/iconFit.ts): a full-size icon stands on its own with a soft
 * shadow, an icon on its own square plate fills the squircle, and a small
 * legacy icon sits on a neutral tile. The Dark, Clear and Tinted looks apply
 * to all three. `data-fit` says which one was used.
 */
export function NativeAppIcon({ src, size = 64, app, className }: { src?: string; size?: number; app?: IconSubject | null; className?: string }) {
  // Your own icon or a pack's for this app, when there is one (src/icons/custom).
  const r = useIconOverride(app ?? null);
  const [bad, setBad] = useState<string | null>(null);
  const iconKey = app ? primaryKey(app) : undefined;
  if (r && r.src !== bad) {
    return <NativeIconBody src={r.src} meta={r.meta} custom follow={r.follow} size={size} className={className} onFail={() => setBad(r.src)} iconKey={iconKey} />;
  }
  return <NativeIconBody src={src} size={size} className={className} iconKey={iconKey} />;
}

/**
 * Draws an icon picture. `custom` pictures (yours, or from a pack) never get a
 * plate: a picture with its own square plate fills the squircle, anything else
 * stands on its own at full size, like a Mac app icon. They keep their colours
 * under Clear and Tinted unless `follow` (Settings › Appearance › Icons).
 */
function NativeIconBody({
  src,
  size = 64,
  meta: metaProp,
  custom,
  follow,
  className,
  onFail,
  iconKey,
}: {
  src?: string;
  size?: number;
  meta?: IconMeta | null;
  custom?: boolean;
  follow?: boolean;
  className?: string;
  onFail?: () => void;
  iconKey?: string;
}) {
  // An icon Windows could not draw answers 404: show the plain placeholder instead.
  const [failed, setFailed] = useState<string | null>(null);
  const shown = src && src !== failed ? src : undefined;
  const uid = useId().replace(/:/g, '');
  const pid = (s: string) => `${uid}-${s}`;
  const look = useLook();
  const meta = metaProp ?? (shown ? parseIconMeta(shown) : null);
  const fit: IconFit = !shown ? 'plate' : custom ? (meta?.opaqueCorners ? 'squircle' : meta?.content ? 'full' : 'plate') : iconFitOf(meta);
  const paint = lookPaint(look, ['#ffffff', '#e4e4e9']);
  // Without a tile of its own, a full-size icon is recoloured like AppIcon's tile-less glyphs.
  const bare = look.style === 'tinted' ? look.accent : look.style === 'clear' ? (look.mode === 'dark' ? '#f2f2f7' : '#3a3a3c') : undefined;
  const mono = custom && !follow ? undefined : fit === 'full' ? bare : paint.mono;
  const monoFilter = mono ? `url(#${pid('mono')})` : undefined;
  // A custom picture that is gone (its file deleted) falls back to the app's own icon.
  const onError = () => (onFail ? onFail() : setFailed(shown ?? null));
  const tileGradient = (
    <linearGradient id={pid('g')} x2="0" y2="1">
      <stop offset="0" stopColor={paint.tile[0]} stopOpacity={paint.opacity[0]} />
      <stop offset="1" stopColor={paint.tile[1]} stopOpacity={paint.opacity[1]} />
    </linearGradient>
  );
  // The visible part of the PNG (its content box), drawn into box p of the tile.
  const cropped = (c: IconBox, p: IconBox, m: { width: number; height: number }) => (
    <svg x={p.x} y={p.y} width={p.w} height={p.h} viewBox={`${c.x} ${c.y} ${c.w} ${c.h}`} overflow="hidden">
      <image href={shown} x="0" y="0" width={m.width} height={m.height} filter={monoFilter} onError={onError} />
    </svg>
  );
  let body: ReactNode;
  if (fit === 'full' && shown && meta?.content) {
    body = <g filter={`url(#${pid('soft')})`}>{cropped(meta.content, fullIconPlacement(meta.content, 100, 50, 49), meta)}</g>;
  } else if (fit === 'squircle' && shown) {
    body = (
      <>
        {/* The plate's own colours cover this; under Clear and Tinted it is the look's tile. */}
        <path d={TILE} fill={mono ? `url(#${pid('g')})` : '#ffffff'} filter={`url(#${pid('s')})`} />
        <g clipPath={`url(#${pid('clip')})`}>
          <image href={shown} {...TILE_BOX} preserveAspectRatio="xMidYMid slice" filter={monoFilter} onError={onError} />
        </g>
        <path d={TILE} fill="none" stroke={look.style === 'clear' ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.25)'} strokeWidth={look.style === 'clear' ? 0.9 : 0.6} />
        <path d={TILE} fill="none" stroke="rgba(0,0,0,.12)" strokeWidth=".4" />
      </>
    );
  } else {
    body = (
      <>
        <path d={TILE} fill={`url(#${pid('g')})`} filter={`url(#${pid('s')})`} />
        <path d={TILE} fill="none" stroke="rgba(0,0,0,.1)" strokeWidth=".5" />
        {shown && meta?.content ? (
          // Windows centres small (legacy) icons on the 256 px canvas without enlarging them: scale the drawing itself to 48%.
          cropped(meta.content, placeContent(meta.content, 48, 50, 49), meta)
        ) : shown ? (
          <image href={shown} x="26" y="25" width="48" height="48" preserveAspectRatio="xMidYMid meet" filter={monoFilter} onError={onError} />
        ) : (
          <rect x="32" y="31" width="36" height="36" rx="8" fill={paint.mono ? paint.mono : '#c7c7cc'} opacity={paint.mono ? 0.6 : 1} />
        )}
      </>
    );
  }
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      style={{ display: 'block', overflow: 'visible' }}
      data-fit={fit}
      data-look={look.style}
      data-custom-icon={custom ? 'true' : undefined}
      data-icon-key={iconKey}
    >
      <defs>
        {tileGradient}
        <clipPath id={pid('clip')}>
          <path d={TILE} />
        </clipPath>
        <filter id={pid('s')} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="1.6" stdDeviation="1.6" floodColor="#000" floodOpacity={look.style === 'clear' ? 0.16 : 0.28} />
        </filter>
        <filter id={pid('soft')} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="1.2" stdDeviation="1.4" floodColor="#000" floodOpacity={look.style === 'clear' ? 0.14 : 0.26} />
        </filter>
        {mono && <GlyphFilters pid={pid} mono={mono} />}
      </defs>
      {body}
    </svg>
  );
}

export function Logo({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block' }}>
      <path d={LOGO_PATH} fill={color} fillRule="evenodd" />
    </svg>
  );
}
