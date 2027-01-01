import { useEffect, useRef, useState } from 'react';
import type { Tile } from '../system/geometry';
import { sys } from '../system/store';
import { useSurfaceWindow } from '../system/surface';

interface Props {
  windowId: string;
  focused: boolean;
  resizable: boolean;
  fullscreen: boolean;
  style?: React.CSSProperties;
}

const X = (
  <svg viewBox="0 0 12 12">
    <path d="M3.6 3.6l4.8 4.8M8.4 3.6L3.6 8.4" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
  </svg>
);
const MINUS = (
  <svg viewBox="0 0 12 12">
    <path d="M2.8 6h6.4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);
const EXPAND = (
  <svg viewBox="0 0 12 12">
    <path d="M3.3 3.3h4L3.3 7.3z" fill="currentColor" />
    <path d="M8.7 8.7h-4l4-4z" fill="currentColor" />
  </svg>
);
const SHRINK = (
  <svg viewBox="0 0 12 12">
    <path d="M6.2 1.9v3.9H2.3z" fill="currentColor" transform="rotate(0)" />
    <path d="M5.8 10.1V6.2h3.9z" fill="currentColor" />
  </svg>
);
const PLUS = (
  <svg viewBox="0 0 12 12">
    <path d="M6 2.8v6.4M2.8 6h6.4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

const TILES: { tile: Tile; label: string; box: [number, number, number, number] }[] = [
  { tile: 'left', label: 'Left', box: [0, 0, 0.5, 1] },
  { tile: 'right', label: 'Right', box: [0.5, 0, 0.5, 1] },
  { tile: 'top', label: 'Top', box: [0, 0, 1, 0.5] },
  { tile: 'bottom', label: 'Bottom', box: [0, 0.5, 1, 0.5] },
  { tile: 'tl', label: 'Top Left', box: [0, 0, 0.5, 0.5] },
  { tile: 'tr', label: 'Top Right', box: [0.5, 0, 0.5, 0.5] },
  { tile: 'bl', label: 'Bottom Left', box: [0, 0.5, 0.5, 0.5] },
  { tile: 'br', label: 'Bottom Right', box: [0.5, 0.5, 0.5, 0.5] },
];

function TileGlyph({ box }: { box: [number, number, number, number] }) {
  const [x, y, w, h] = box;
  return (
    <svg viewBox="0 0 22 16" width="22" height="16">
      <rect x=".5" y=".5" width="21" height="15" rx="2.5" fill="none" stroke="currentColor" opacity=".55" />
      <rect x={1.8 + x * 18.4} y={1.8 + y * 12.4} width={w * 18.4} height={h * 12.4} rx="1.4" fill="currentColor" />
    </svg>
  );
}

export function TrafficLights({ windowId, focused, resizable, fullscreen, style }: Props) {
  const [hover, setHover] = useState(false);
  const [alt, setAlt] = useState(false);
  const [popover, setPopover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const s = sys();
  const win = useSurfaceWindow();

  useEffect(() => {
    if (!hover) return;
    const k = (e: KeyboardEvent) => setAlt(e.altKey);
    win.addEventListener('keydown', k);
    win.addEventListener('keyup', k);
    return () => {
      win.removeEventListener('keydown', k);
      win.removeEventListener('keyup', k);
    };
  }, [hover, win]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const enterZoom = () => {
    if (!resizable) return;
    timer.current = setTimeout(() => setPopover(true), 650);
  };
  const leaveZoom = () => {
    if (timer.current) clearTimeout(timer.current);
  };

  return (
    <div
      className={`traffic${focused || hover ? '' : ' inactive'}${hover ? ' hover' : ''}`}
      style={style}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => {
        setHover(false);
        setPopover(false);
        leaveZoom();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button className="tl tl-close" aria-label="Close" onClick={() => s.close(windowId)}>
        {X}
      </button>
      <button className="tl tl-min" aria-label="Minimize" disabled={fullscreen} onClick={() => s.minimize(windowId)}>
        {MINUS}
      </button>
      <button
        className="tl tl-zoom"
        aria-label={fullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
        disabled={!resizable}
        onMouseEnter={enterZoom}
        onMouseLeave={leaveZoom}
        onClick={(e) => {
          setPopover(false);
          if (e.altKey && !fullscreen) s.toggleZoom(windowId);
          else s.toggleFullscreen(windowId);
        }}
      >
        {alt && !fullscreen ? PLUS : fullscreen ? SHRINK : EXPAND}
      </button>
      {popover && (
        <div className="tile-popover" onMouseDown={(e) => e.stopPropagation()}>
          <div className="tile-section">Move &amp; Resize</div>
          <div className="tile-row">
            {TILES.slice(0, 4).map((t) => (
              <button key={t.tile} title={t.label} onClick={() => (setPopover(false), s.tile(windowId, t.tile))}>
                <TileGlyph box={t.box} />
              </button>
            ))}
          </div>
          <div className="tile-row">
            {TILES.slice(4).map((t) => (
              <button key={t.tile} title={t.label} onClick={() => (setPopover(false), s.tile(windowId, t.tile))}>
                <TileGlyph box={t.box} />
              </button>
            ))}
          </div>
          <div className="tile-sep" />
          <button className="tile-item" onClick={() => (setPopover(false), s.tile(windowId, 'fill'))}>
            Fill
          </button>
          <button className="tile-item" onClick={() => (setPopover(false), s.toggleFullscreen(windowId))}>
            {fullscreen ? 'Exit Full Screen' : 'Full Screen'}
          </button>
        </div>
      )}
    </div>
  );
}
