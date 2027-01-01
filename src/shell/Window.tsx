import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { appFor } from '../apps/registry';
import { AppIcon } from '../icons/AppIcon';
import { MENUBAR_H, snapZone, tileRect } from '../system/geometry';
import { useSettings } from '../system/settings';
import { currentWorkArea, useSystem } from '../system/store';
import type { AppProps, Rect, WindowState } from '../system/types';
import { WindowContext } from '../system/window-context';
import { dockTargetRect, genie, resetMotionStyles, scaleInto } from './motion';
import { useShell } from './shellState';
import { TrafficLights } from './TrafficLights';
import { useScreen } from './useScreen';
import './window.css';

const lazyCache = new Map<string, ComponentType<AppProps>>();
function appComponent(appId: string): ComponentType<AppProps> | null {
  const def = appFor(appId);
  if (!def?.load) return null;
  let c = lazyCache.get(appId);
  if (!c) {
    c = lazy(def.load);
    lazyCache.set(appId, c);
  }
  return c;
}

class AppBoundary extends Component<{ appId: string; windowId: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error(`[${this.props.appId}]`, error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const name = appFor(this.props.appId)?.name ?? 'The app';
    return (
      <div className="app-crash">
        <AppIcon id={this.props.appId} size={64} />
        <h3>{name} quit unexpectedly.</h3>
        <p>{this.state.error.message}</p>
        <div className="hstack" style={{ gap: 8 }}>
          <button className="btn" onClick={() => useSystem.getState().close(this.props.windowId)}>
            Close
          </button>
          <button className="btn primary" onClick={() => this.setState({ error: null })}>
            Reopen
          </button>
        </div>
      </div>
    );
  }
}

/** The app inside a window, with its crash screen and loading state. Shared by classic and native windows. */
export function AppBody({ win }: { win: WindowState }) {
  const App = useMemo(() => appComponent(win.appId), [win.appId]);
  return (
    <WindowContext.Provider value={{ id: win.id, appId: win.appId }}>
      <AppBoundary appId={win.appId} windowId={win.id}>
        <Suspense fallback={<div className="app-loading" />}>{App && <App windowId={win.id} props={win.props} />}</Suspense>
      </AppBoundary>
    </WindowContext.Provider>
  );
}

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const NO_DRAG = 'button, input, textarea, select, a, [contenteditable="true"], [data-no-drag], .traffic, iframe, webview';

export function Window({ win, z }: { win: WindowState; z: number }) {
  const def = appFor(win.appId)!;
  const focused = useSystem((s) => s.focusedId === win.id);
  const spaceIdx = useSystem((s) => s.spaces.findIndex((sp) => sp.id === win.spaceId));
  const curIdx = useSystem((s) => s.spaces.findIndex((sp) => sp.id === s.currentSpace));
  const overlay = useSystem((s) => s.overlay);
  const missionRect = useShell((s) => s.mission?.[win.id]);
  const minimizeEffect = useSettings((s) => s.minimizeEffect);
  const toIcon = useSettings((s) => s.minimizeToAppIcon);
  const dockPosition = useSettings((s) => s.dockPosition);
  const dblClick = useSettings((s) => s.titlebarDoubleClick);
  const reduceMotion = useSettings((s) => s.reduceMotion);
  const margins = useSettings((s) => s.tilingMargins);
  const scr = useScreen();
  const outer = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [interacting, setInteracting] = useState(false);
  const resizable = def.resizable !== false;
  const sys = useSystem.getState();

  const rect: Rect = win.fullscreen ? { x: 0, y: 0, w: scr.w, h: scr.h } : win;
  const inMission = !!missionRect;
  const showDesktop = overlay === 'desktop' && spaceIdx === curIdx;

  let transform: string;
  if (missionRect) {
    const s = missionRect.w / rect.w;
    transform = `translate3d(${missionRect.x}px, ${missionRect.y}px, 0) scale(${s})`;
  } else if (showDesktop) {
    // Push windows past the nearest screen edges, like Show Desktop.
    const cx = rect.x + rect.w / 2 - scr.w / 2;
    const cy = rect.y + rect.h / 2 - scr.h / 2;
    const dx = cx >= 0 ? scr.w - rect.x - 40 : -(rect.x + rect.w) + 40;
    const dy = cy >= 0 ? scr.h - rect.y - 30 : -(rect.y + rect.h) + 30;
    transform = `translate3d(${rect.x + dx}px, ${rect.y + dy}px, 0)`;
  } else {
    const off = (spaceIdx - curIdx) * (scr.w + 80);
    transform = `translate3d(${rect.x + off}px, ${rect.y}px, 0)`;
  }

  // Keyboard focus follows window focus unless something inside already has it.
  useEffect(() => {
    const el = frame.current;
    if (focused && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [focused]);

  // Minimize and restore animations.
  useLayoutEffect(() => {
    if (win.phase !== 'minimizing' && win.phase !== 'restoring') return;
    const el = frame.current;
    if (!el) return;
    const reverse = win.phase === 'restoring';
    if (reverse) {
      el.style.clipPath = 'polygon(0 0, 0 0, 0 0)';
      el.style.visibility = '';
    }
    let cancelled = false;
    requestAnimationFrame(() => {
      if (cancelled) return;
      const from: Rect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      const to =
        dockTargetRect(toIcon ? `app:${win.appId}` : `win:${win.id}`) ??
        dockTargetRect(`app:${win.appId}`) ?? { x: scr.w / 2 - 24, y: scr.h - 56, w: 48, h: 48 };
      const side = dockPosition;
      const run = reduceMotion
        ? Promise.resolve()
        : minimizeEffect === 'genie'
          ? genie(el, from, to, side, reverse)
          : scaleInto(el, from, to, reverse);
      void run.then(() => {
        if (cancelled) return;
        if (!reverse) el.style.visibility = 'hidden';
        resetMotionStyles(el);
        useSystem.getState().setPhaseOf(win.id, reverse ? 'open' : 'minimized');
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.phase]);

  useEffect(() => {
    if (win.phase === 'opening' && reduceMotion) sys.setPhaseOf(win.id, 'open');
    if (win.phase === 'open' && frame.current) frame.current.style.visibility = '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.phase]);

  // ---------- moving ----------
  const startMove = (e: React.PointerEvent) => {
    if (e.button !== 0 || inMission || win.fullscreen) return;
    const target = e.target as HTMLElement;
    if (target.closest(NO_DRAG)) return;
    if (def.titleBar === 'unified' && !target.closest('[data-drag]')) return;
    const el = outer.current!;
    // Listen on the window and capture nothing until the pointer really moves,
    // so a plain click on a sidebar row or toolbar label still reaches it.
    const handle = window;
    const sx = e.clientX;
    const sy = e.clientY;
    let ox = win.x;
    const oy = win.y;
    let w = win.w;
    let h = win.h;
    let nx = ox;
    let ny = oy;
    let started = false;
    let zone: ReturnType<typeof snapZone> = null;
    const area = currentWorkArea();
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!started) {
        if (Math.hypot(dx, dy) < 3) return;
        started = true;
        setInteracting(true);
        document.body.classList.add('is-dragging');
        if ((win.tiled || win.zoomed) && win.restore) {
          const ratio = (sx - win.x) / win.w;
          w = win.restore.w;
          h = win.restore.h;
          ox = sx - ratio * w;
          el.style.width = `${w}px`;
          el.style.height = `${h}px`;
        }
      }
      nx = Math.round(ox + dx);
      ny = Math.round(Math.max(MENUBAR_H, oy + dy));
      el.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
      zone = resizable ? snapZone(ev.clientX, ev.clientY, scr) : null;
      const snap = zone ? tileRect(area, zone, margins ? 8 : 0) : null;
      const cur = useShell.getState().snap;
      if (JSON.stringify(cur) !== JSON.stringify(snap)) useShell.getState().set({ snap });
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('is-dragging');
      useShell.getState().set({ snap: null });
      if (!started) return;
      // Swallow the click that ends a drag, but only that one.
      const swallow = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      setInteracting(false);
      // Leave the inline size at what React renders next. Clearing it would
      // stick, since React only rewrites styles whose value changed.
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      if (zone) sys.tile(win.id, zone);
      else sys.setBounds(win.id, { x: nx, y: ny, w, h }, false);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  const titleDoubleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest(NO_DRAG)) return;
    if (def.titleBar === 'unified' && !target.closest('[data-drag]')) return;
    if (def.titleBar === 'hud') return;
    if (dblClick === 'zoom') sys.toggleZoom(win.id);
    else if (dblClick === 'minimize') sys.minimize(win.id);
  };

  // ---------- resizing ----------
  const startResize = (edge: Edge) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    sys.focus(win.id);
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const el = outer.current!;
    const start = { x: win.x, y: win.y, w: win.w, h: win.h };
    const sx = e.clientX;
    const sy = e.clientY;
    const min = def.minSize ?? { w: 240, h: 160 };
    let r = { ...start };
    setInteracting(true);
    document.body.classList.add('is-dragging');
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      r = { ...start };
      if (edge.includes('e')) r.w = Math.max(min.w, start.w + dx);
      if (edge.includes('s')) r.h = Math.max(min.h, Math.min(start.h + dy, scr.h - start.y));
      if (edge.includes('w')) {
        r.w = Math.max(min.w, start.w - dx);
        r.x = start.x + start.w - r.w;
      }
      if (edge.includes('n')) {
        const maxH = start.y + start.h - MENUBAR_H;
        r.h = Math.min(maxH, Math.max(min.h, start.h - dy));
        r.y = start.y + start.h - r.h;
      }
      el.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
      el.style.width = `${r.w}px`;
      el.style.height = `${r.h}px`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('is-dragging');
      setInteracting(false);
      el.style.width = `${r.w}px`;
      el.style.height = `${r.h}px`;
      sys.setBounds(win.id, r, false);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  // ---------- Mission Control interactions ----------
  const missionDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = outer.current!;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    const base = missionRect!;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!dragging && Math.hypot(dx, dy) > 6) {
        dragging = true;
        useShell.getState().set({ missionDrag: win.id });
        setInteracting(true);
      }
      if (dragging) {
        const s = (base.w / rect.w) * 0.8;
        el.style.transform = `translate3d(${base.x + dx}px, ${base.y + dy}px, 0) scale(${s})`;
        const over = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.spaceId);
        document.querySelectorAll('.space-thumb.drop').forEach((n) => n.classList.remove('drop'));
        over?.classList.add('drop');
      }
    };
    const up = (ev: PointerEvent) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      useShell.getState().set({ missionDrag: null });
      document.querySelectorAll('.space-thumb.drop').forEach((n) => n.classList.remove('drop'));
      setInteracting(false);
      // Put the thumbnail back; React won't, as its transform didn't change.
      el.style.transform = transform;
      if (!dragging) {
        sys.setOverlay(null);
        sys.focus(win.id);
        return;
      }
      const over = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.spaceId) as
        | HTMLElement
        | undefined;
      if (over?.dataset.spaceId) {
        if (over.dataset.spaceId === 'new') {
          sys.addSpace();
          const spaces = useSystem.getState().spaces;
          sys.moveToSpace(win.id, spaces[spaces.length - 1].id);
        } else sys.moveToSpace(win.id, over.dataset.spaceId);
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  };

  const exposeHidden = overlay === 'expose' && !missionRect && spaceIdx === curIdx;
  const hidden = win.phase === 'minimized' || win.hidden;
  const classes = [
    'window',
    `tb-${def.titleBar}`,
    focused && !inMission ? 'focused' : 'inactive',
    win.fullscreen ? 'fullscreen' : '',
    interacting ? 'interacting' : '',
    inMission ? 'in-mission' : '',
    reduceMotion ? 'no-motion' : '',
  ].join(' ');

  const frameClass = ['window-frame', win.phase === 'opening' ? 'anim-open' : '', win.phase === 'closing' ? 'anim-close' : ''].join(' ');

  const trafficPos: React.CSSProperties =
    def.titleBar === 'unified' ? { left: 20, top: 20 } : def.titleBar === 'hud' ? { left: 12, top: 12 } : { left: 8, top: 8 };

  return (
    <div
      ref={outer}
      className={classes}
      data-window={win.id}
      data-app={win.appId}
      style={{
        transform,
        width: rect.w,
        height: rect.h,
        zIndex: z,
        visibility: hidden ? 'hidden' : undefined,
        pointerEvents: hidden || exposeHidden || win.phase === 'closing' ? 'none' : undefined,
        opacity: exposeHidden ? 0 : undefined,
        transformOrigin: '0 0',
      }}
      onPointerDownCapture={() => {
        if (!inMission && !focused) sys.focus(win.id);
      }}
    >
      <div
        ref={frame}
        className={frameClass}
        tabIndex={-1}
        style={{ background: def.background }}
        onAnimationEnd={(e) => {
          if (e.target === frame.current && win.phase === 'opening') sys.setPhaseOf(win.id, 'open');
        }}
        onPointerDown={def.titleBar !== 'standard' ? startMove : undefined}
        onDoubleClick={def.titleBar === 'unified' ? titleDoubleClick : undefined}
      >
        {def.titleBar === 'standard' && (
          <div className="titlebar" onPointerDown={startMove} onDoubleClick={titleDoubleClick}>
            <div className="title">{win.title}</div>
          </div>
        )}
        <TrafficLights windowId={win.id} focused={focused} resizable={resizable} fullscreen={win.fullscreen} style={trafficPos} />
        <div className="window-content">
          <AppBody win={win} />
        </div>
        {inMission && (
          <div
            className="mission-catcher"
            onPointerDown={missionDown}
            onPointerEnter={() => useShell.getState().set({ missionHover: win.id })}
            onPointerLeave={() => useShell.getState().missionHover === win.id && useShell.getState().set({ missionHover: null })}
          />
        )}
      </div>
      {resizable && !win.fullscreen && !inMission && EDGES.map((edge) => <div key={edge} className={`rz rz-${edge}`} onPointerDown={startResize(edge)} />)}
    </div>
  );
}
