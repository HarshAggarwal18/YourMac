/**
 * Mission Control in shell mode: every window on this display, YourMac's and
 * other apps', spread out so you can pick one. The pictures are snapshots of
 * the real windows, refreshed while Mission Control is open.
 */
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { appFor } from '../../apps/registry';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { fromExtApp } from '../../icons/custom/subject';
import { spreadLayout } from '../../system/geometry';
import { native } from '../../system/native';
import { activeAppId, sys, useSystem } from '../../system/store';
import { fromScreen, useSurface } from '../../system/surface';
import type { Rect } from '../../system/types';
import { useShell } from '../shellState';
import { usePresence } from '../usePresence';
import { useScreen } from '../useScreen';
import { useWallpaperBackground } from '../useWallpaper';
import { displayOfRect } from './displays';
import { appKeyOf, externalApps, focusWindow, iconOf, useExternal, useExternalApps, type ExtApp } from './external';

const desktop = () => native!.desktop!;
const BAR_H = 140;
const REFRESH_MS = 1500;

interface Card {
  key: string;
  title: string;
  /** Where the window really is, in this overlay's coordinates. */
  from: Rect;
  internal?: string;
  hwnd?: number;
  appId?: string;
  icon?: string;
  /** The Windows app it belongs to, for its custom icon. */
  ext?: ExtApp;
}

export function ShellMission() {
  const overlay = useSystem((s) => s.overlay);
  const open = overlay === 'mission' || overlay === 'expose';
  const { mounted, closing } = usePresence(open, 320);
  // "Show All Windows" picks the app for App Exposé; the next one is for the app in front again.
  useEffect(() => {
    if (!open && useShell.getState().exposeApp) useShell.getState().set({ exposeApp: null });
  }, [open]);
  if (!mounted) return null;
  return <Mission closing={closing} expose={overlay === 'expose'} />;
}

function Mission({ closing, expose }: { closing: boolean; expose: boolean }) {
  const surface = useSurface();
  const win = surface.win;
  const scr = useScreen();
  const windows = useSystem((s) => s.windows);
  const focusedId = useSystem((s) => s.focusedId);
  const currentSpace = useSystem((s) => s.currentSpace);
  const spaces = useSystem((s) => s.spaces);
  // The desktop picture as the desktop shows it (a custom photo, the dark variant).
  const wallpaper = useWallpaperBackground();
  const ext = useExternal((s) => s.windows);
  const front = useExternal((s) => s.front);
  const exposeApp = useShell((s) => s.exposeApp);
  useExternalApps();
  const [shots, setShots] = useState<Record<string, string>>({});
  const [spread, setSpread] = useState(false);
  const [hover, setHover] = useState<string | null>(null);

  const cards: Card[] = useMemo(() => {
    const onThis = (r: Rect) => displayOfRect(r)?.id === surface.displayId;
    const local = (r: Rect): Rect => ({ ...fromScreen(win, r.x, r.y), w: r.w, h: r.h });
    // App Exposé: the app chosen from the Dock, else the app in front.
    const frontKey = exposeApp ? (exposeApp.kind === 'ext' ? exposeApp.key : null) : front !== null && ext[front] ? appKeyOf(ext[front]) : null;
    const internalApp = exposeApp ? (exposeApp.kind === 'int' ? exposeApp.appId : null) : frontKey ? null : activeAppId({ focusedId, windows });
    const list: Card[] = [];
    for (const w of Object.values(windows)) {
      if (w.spaceId !== currentSpace || w.hidden || w.phase !== 'open') continue;
      if (expose && w.appId !== internalApp) continue;
      if (!onThis(w)) continue;
      list.push({ key: `int:${w.id}`, title: w.title || appFor(w.appId)?.name || '', from: local(w), internal: w.id, appId: w.appId });
    }
    for (const app of externalApps()) {
      if (expose && app.key !== frontKey) continue;
      for (const w of app.windows) {
        if (w.minimized || !w.bounds) continue;
        const r = { x: w.bounds.x, y: w.bounds.y, w: w.bounds.width, h: w.bounds.height };
        if (!onThis(r)) continue;
        list.push({ key: `ext:${w.hwnd}`, title: w.title || app.name, from: local(r), hwnd: w.hwnd, icon: iconOf(app), ext: app });
      }
    }
    return list;
  }, [windows, currentSpace, expose, exposeApp, ext, front, focusedId, surface.displayId, win]);

  // Lay the cards out below the Spaces bar.
  const targets = useMemo(() => {
    const top = expose ? 60 : BAR_H;
    const area = { x: 50, y: top, w: scr.w - 100, h: scr.h - top - 60 };
    return spreadLayout(
      cards.map((c) => c.from),
      area,
      36,
    );
  }, [cards, scr.w, scr.h, expose]);

  // Start where the windows are, then glide into place.
  useLayoutEffect(() => {
    const id = win.requestAnimationFrame(() => setSpread(!closing));
    return () => win.cancelAnimationFrame(id);
  }, [closing, win]);

  // Snapshots of the real windows, refreshed while open.
  const keys = cards.map((c) => c.key).join();
  useEffect(() => {
    if (closing) return;
    let live = true;
    const grab = async () => {
      for (const c of cards) {
        try {
          let url: string | undefined;
          if (c.internal) url = await desktop().window(`win:${c.internal}`, 'capture', 640);
          else if (c.hwnd !== undefined) {
            const r = (await desktop().helper('window.snapshot', { hwnd: c.hwnd, maxWidth: 640, maxHeight: 480 })) as { png: string };
            url = `data:image/png;base64,${r.png}`;
          }
          if (live && url) setShots((s) => ({ ...s, [c.key]: url! }));
        } catch {
          /* the window went away or can't be drawn: keep its icon */
        }
      }
    };
    void grab();
    const t = win.setInterval(() => void grab(), REFRESH_MS);
    return () => {
      live = false;
      win.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, closing, win]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        sys().setOverlay(null);
      }
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [win]);

  const pick = (c: Card) => {
    sys().setOverlay(null);
    if (c.internal) sys().focus(c.internal);
    else if (c.hwnd !== undefined) void focusWindow(c.hwnd);
  };

  let desktopN = 0;
  return (
    <>
      <div
        className={`mc-backdrop shell-mc-backdrop${closing ? ' closing' : ''}`}
        style={{ background: wallpaper }}
        onPointerDown={() => sys().setOverlay(null)}
        data-testid="mission-control"
      />
      {!expose && (
        <div className={`mc-spaces${closing ? ' closing' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
          <div className="mc-strip">
            {spaces.map((sp) => {
              const label = sp.fullscreenWindow ? (windows[sp.fullscreenWindow]?.title ?? 'Full Screen') : `Desktop ${++desktopN}`;
              return (
                <div key={sp.id} className="mc-space">
                  <div
                    className={`space-thumb${sp.id === currentSpace ? ' active' : ''}`}
                    style={{ width: 150, height: Math.round((150 * scr.h) / scr.w), background: wallpaper }}
                    onClick={() => {
                      sys().switchSpace(sp.id);
                      sys().setOverlay(null);
                    }}
                  />
                  <div className="space-label">{label}</div>
                </div>
              );
            })}
          </div>
          <button className="mc-add space-thumb-new" onClick={() => sys().addSpace()} aria-label="Add Desktop">
            +
          </button>
        </div>
      )}
      {cards.map((c, i) => {
        const to = targets[i];
        const r = spread && to ? to : c.from;
        const shot = shots[c.key];
        return (
          <div
            key={c.key}
            className={`shell-mc-card${hover === c.key ? ' hover' : ''}`}
            style={{ left: 0, top: 0, width: r.w, height: r.h, transform: `translate(${r.x}px, ${r.y}px)` }}
            onPointerEnter={() => setHover(c.key)}
            onPointerLeave={() => setHover((h) => (h === c.key ? null : h))}
            onClick={() => pick(c)}
          >
            {shot ? <img src={shot} alt="" draggable={false} /> : <div className="shell-mc-blank" />}
            <div className="shell-mc-icon">{c.appId ? <AppIcon id={c.appId} size={48} /> : <NativeAppIcon src={c.icon} size={48} app={c.ext && fromExtApp(c.ext)} />}</div>
            {hover === c.key && spread && (
              <div className="mc-label shell-mc-title">
                <span>{c.title}</span>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
