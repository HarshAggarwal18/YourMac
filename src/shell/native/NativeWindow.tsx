import { useEffect, useRef } from 'react';
import { appFor } from '../../apps/registry';
import { useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import { TrafficLights } from '../TrafficLights';
import { AppBody } from '../Window';
import '../window.css';
import './native.css';

/**
 * A YourMac window drawn into its own native window (shell mode).
 *
 * Windows moves and resizes the window itself: the title bar and toolbars are
 * drag regions (-webkit-app-region), and the frame's edges resize it. So this
 * component only draws the frame; the window manager keeps the store and the
 * native window in step.
 */
export function NativeWindow({ id }: { id: string }) {
  const win = useSystem((s) => s.windows[id]);
  const focused = useSystem((s) => s.focusedId === id);
  const frame = useRef<HTMLDivElement>(null);
  const dom = useSurfaceWindow();

  // Keyboard focus follows window focus unless something inside already has it.
  useEffect(() => {
    const el = frame.current;
    if (focused && el && !el.contains(dom.document.activeElement)) el.focus({ preventScroll: true });
  }, [focused, dom]);

  useEffect(() => {
    if (win) dom.document.title = win.title;
  }, [win?.title, dom, win]);

  if (!win) return null;
  const def = appFor(win.appId);
  if (!def) return null;
  const resizable = def.resizable !== false;
  const trafficPos: React.CSSProperties =
    def.titleBar === 'unified' ? { left: 20, top: 20 } : def.titleBar === 'hud' ? { left: 12, top: 12 } : { left: 8, top: 8 };
  const classes = ['window', 'native', `tb-${def.titleBar}`, focused ? 'focused' : 'inactive', win.fullscreen ? 'fullscreen' : ''].join(' ');

  return (
    <div className={classes} data-window={win.id} data-app={win.appId}>
      <div ref={frame} className="window-frame" tabIndex={-1} style={{ background: def.background }}>
        {/* Drag strip first in the DOM: later no-drag elements cut holes in it. */}
        {def.titleBar !== 'standard' && <div className="native-drag" aria-hidden />}
        {def.titleBar === 'standard' && (
          <div className="titlebar">
            <div className="title">{win.title}</div>
          </div>
        )}
        <TrafficLights windowId={win.id} focused={focused} resizable={resizable} fullscreen={win.fullscreen} style={trafficPos} />
        <div className="window-content">
          <AppBody win={win} />
        </div>
      </div>
    </div>
  );
}
