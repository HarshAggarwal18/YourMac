import { useEffect, useLayoutEffect } from 'react';
import { appFor } from '../../apps/registry';
import { AppIcon } from '../../icons/AppIcon';
import { spreadLayout } from '../../system/geometry';
import { useSettings } from '../../system/settings';
import { activeAppId, sys, useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import type { Space, WindowState } from '../../system/types';
import { wallpaperById } from '../../system/wallpapers';
import { useShell } from '../shellState';
import { usePresence } from '../usePresence';
import { useScreen } from '../useScreen';

const BAR_H = 140;

/** Mission Control (all windows + Spaces bar) and App Exposé (one app). */
export function MissionControl() {
  const overlay = useSystem((s) => s.overlay);
  const open = overlay === 'mission' || overlay === 'expose';
  const { mounted, closing } = usePresence(open, 380);
  const windows = useSystem((s) => s.windows);
  const currentSpace = useSystem((s) => s.currentSpace);
  const focusedId = useSystem((s) => s.focusedId);
  const scr = useScreen();

  // Compute target rects for the windows; Window reads them from the shell store.
  useLayoutEffect(() => {
    if (!open) {
      useShell.getState().set({ mission: null, missionHover: null, exposeApp: null });
      return;
    }
    // App Exposé: the app chosen with "Show All Windows" in the Dock, else the app in front.
    const chosen = useShell.getState().exposeApp;
    const app = chosen?.kind === 'int' ? chosen.appId : activeAppId({ focusedId, windows });
    const list = Object.values(windows).filter(
      (w) =>
        w.spaceId === currentSpace &&
        !w.hidden &&
        w.phase !== 'minimized' &&
        w.phase !== 'minimizing' &&
        w.phase !== 'closing' &&
        (overlay === 'mission' || w.appId === app),
    );
    const top = overlay === 'mission' ? BAR_H : 60;
    const st = useSettings.getState();
    const dock = st.dockAutohide ? 0 : st.dockSize + 24;
    const pad = { l: 50, r: 50, b: 40 };
    if (st.dockPosition === 'bottom') pad.b += dock;
    else if (st.dockPosition === 'left') pad.l += dock;
    else pad.r += dock;
    const area = { x: pad.l, y: top, w: scr.w - pad.l - pad.r, h: scr.h - top - pad.b };
    const rects = spreadLayout(
      list.map((w) => (w.fullscreen ? { x: 0, y: 0, w: scr.w, h: scr.h } : { x: w.x, y: w.y, w: w.w, h: w.h })),
      area,
      36,
    );
    const map: Record<string, { x: number; y: number; w: number; h: number }> = {};
    list.forEach((w, i) => (map[w.id] = rects[i]));
    useShell.getState().set({ mission: map });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, overlay, currentSpace, Object.keys(windows).join(), scr.w, scr.h]);

  if (!mounted) return null;
  return <MissionChrome closing={closing} expose={overlay === 'expose'} />;
}

function MissionChrome({ closing, expose }: { closing: boolean; expose: boolean }) {
  const spaces = useSystem((s) => s.spaces);
  const current = useSystem((s) => s.currentSpace);
  const windows = useSystem((s) => s.windows);
  const mission = useShell((s) => s.mission);
  const hover = useShell((s) => s.missionHover);
  const dragging = useShell((s) => s.missionDrag);
  const wallpaper = useSettings((s) => s.wallpaper);
  const scr = useScreen();
  const win = useSurfaceWindow();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'F3') {
        e.preventDefault();
        sys().setOverlay(null);
      }
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [win]);

  const hovered = hover && mission?.[hover] ? { w: windows[hover], r: mission[hover] } : null;
  let desktopN = 0;

  return (
    <>
      <div className={`mc-backdrop${closing ? ' closing' : ''}`} onPointerDown={() => sys().setOverlay(null)} data-testid="mission-control" />
      {!expose && (
        <div className={`mc-spaces${closing ? ' closing' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
          <div className="mc-strip">
            {spaces.map((sp) => {
              const label = sp.fullscreenWindow ? (windows[sp.fullscreenWindow]?.title ?? 'Full Screen') : `Desktop ${++desktopN}`;
              return (
                <SpaceThumb
                  key={sp.id}
                  space={sp}
                  label={label}
                  active={sp.id === current}
                  windows={Object.values(windows).filter((w) => w.spaceId === sp.id && w.phase !== 'closing' && w.phase !== 'minimized' && !w.hidden)}
                  wallpaper={wallpaperById(wallpaper).css}
                  scr={scr}
                  canRemove={spaces.filter((s) => !s.fullscreenWindow).length > 1 || !!sp.fullscreenWindow}
                />
              );
            })}
          </div>
          <button className={`mc-add space-thumb-new${dragging ? ' drop-zone' : ''}`} data-space-id="new" onClick={() => sys().addSpace()} aria-label="Add Desktop">
            +
          </button>
        </div>
      )}
      {hovered && !dragging && (
        <div className="mc-label" style={{ left: hovered.r.x + hovered.r.w / 2, top: hovered.r.y + hovered.r.h + 10 }}>
          <AppIcon id={hovered.w.appId} size={18} />
          <span>{hovered.w.title || appFor(hovered.w.appId)?.name}</span>
        </div>
      )}
    </>
  );
}

function SpaceThumb({
  space,
  label,
  active,
  windows,
  wallpaper,
  scr,
  canRemove,
}: {
  space: Space;
  label: string;
  active: boolean;
  windows: WindowState[];
  wallpaper: string;
  scr: { w: number; h: number };
  canRemove: boolean;
}) {
  const w = 150;
  const h = Math.round((w * scr.h) / scr.w);
  const k = w / scr.w;
  return (
    <div className="mc-space">
      <div
        className={`space-thumb${active ? ' active' : ''}`}
        data-space-id={space.id}
        style={{ width: w, height: h, background: wallpaper }}
        onClick={() => {
          sys().switchSpace(space.id);
          sys().setOverlay(null);
        }}
      >
        {windows.map((win) => {
          const r = win.fullscreen ? { x: 0, y: 0, w: scr.w, h: scr.h } : win;
          return (
            <div key={win.id} className="space-win" style={{ left: r.x * k, top: r.y * k, width: r.w * k, height: r.h * k }}>
              <AppIcon id={win.appId} size={Math.max(12, Math.min(28, r.w * k * 0.35))} />
            </div>
          );
        })}
        {canRemove && (
          <button
            className="space-close"
            aria-label={`Remove ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              sys().removeSpace(space.id);
            }}
          >
            ×
          </button>
        )}
      </div>
      <div className="space-label">{label}</div>
    </div>
  );
}
