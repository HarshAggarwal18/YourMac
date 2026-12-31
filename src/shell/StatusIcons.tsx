/** Menu bar status glyphs, drawn to sit on the 24px bar like system symbols. */

export function WifiGlyph({ off = false }: { off?: boolean }) {
  return (
    <svg width="17" height="13" viewBox="0 0 17 13" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity={off ? 0.35 : 1}>
        <path d="M1.4 4.6a10.2 10.2 0 0 1 14.2 0" />
        <path d="M3.9 7.3a6.6 6.6 0 0 1 9.2 0" />
        <path d="M6.3 9.9a3.2 3.2 0 0 1 4.4 0" />
      </g>
      <circle cx="8.5" cy="11.8" r="1.1" fill="currentColor" opacity={off ? 0.35 : 1} />
      {off && <path d="M2 1l13 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
  );
}

export function BatteryGlyph({ level, charging }: { level: number; charging: boolean }) {
  const w = Math.max(1.5, Math.round(18 * level * 10) / 10);
  const low = level <= 0.2 && !charging;
  return (
    <svg width="27" height="13" viewBox="0 0 27 13" aria-hidden="true">
      <rect x="0.75" y="0.75" width="22.5" height="11.5" rx="3.4" fill="none" stroke="currentColor" strokeOpacity=".45" strokeWidth="1.1" />
      <path d="M24.6 4.4v4.2c.9-.3 1.5-1.1 1.5-2.1s-.6-1.8-1.5-2.1z" fill="currentColor" fillOpacity=".45" />
      <rect x="2.6" y="2.6" width={w} height="7.8" rx="1.8" fill={low ? '#ff3b30' : 'currentColor'} />
      {charging && <path d="M13 1.6L8.6 7.1h3.2l-1.2 4.3 4.6-5.7h-3.2z" fill="currentColor" stroke="var(--bolt-stroke, #000)" strokeWidth=".6" />}
    </svg>
  );
}

export function ControlCenterGlyph() {
  return (
    <svg width="15" height="14" viewBox="0 0 15 14" aria-hidden="true">
      <rect x="0.8" y="0.8" width="13.4" height="5.2" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="11.6" cy="3.4" r="1.6" fill="currentColor" />
      <rect x="0.8" y="8" width="13.4" height="5.2" rx="2.6" fill="currentColor" />
      <circle cx="3.4" cy="10.6" r="1.6" fill="var(--cc-knob, #000)" />
    </svg>
  );
}

export function SearchGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="5.8" cy="5.8" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M9.3 9.3l3.6 3.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function FocusGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
      <path d="M8.9 1.2A5.6 5.6 0 1 0 11.8 9 4.6 4.6 0 0 1 8.9 1.2z" fill="currentColor" />
    </svg>
  );
}
