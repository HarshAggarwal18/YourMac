import { useEffect, useMemo, useRef, useState } from 'react';
import { isInternalAppShown } from '../../apps/availability';
import { APPS } from '../../apps/registry';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { iconMenuItems } from '../../icons/custom/actions';
import { builtinSubject, fromExternal, type IconSubject } from '../../icons/custom/subject';
import { launchApp } from '../../system/appLaunch';
import { recordLaunch } from '../../system/frecency';
import { compareNames, rankApps } from '../../system/search';
import { sys, useSystem } from '../../system/store';
import { toScreen, useSurfaceWindow, winOf } from '../../system/surface';
import { usePresence } from '../usePresence';
import { useScreen } from '../useScreen';
import { useBlurredWallpaper } from '../useWallpaper';

interface Tile {
  /** Frecency key: 'app:<id>' or 'ext:<target>'. */
  key: string;
  name: string;
  keywords?: string[];
  icon: React.ReactNode;
  /** Which app it is, for Get Info and Change Icon… */
  subject: IconSubject;
  open: () => void;
}

export function Launchpad() {
  const open = useSystem((s) => s.overlay === 'launchpad');
  const { mounted, closing } = usePresence(open, 220);
  if (!mounted) return null;
  return <LaunchpadView closing={closing} />;
}

function LaunchpadView({ closing }: { closing: boolean }) {
  const externalApps = useSystem((s) => s.externalApps);
  const scr = useScreen();
  const win = useSurfaceWindow();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const wheelLock = useRef(0);
  // Like a Mac: the desktop picture, blurred and a little darker, hides the windows.
  // Until the blurred copy exists (or if it cannot be drawn) the translucent look stays.
  const background = useBlurredWallpaper();
  const close = () => sys().setOverlay(null);

  const tiles: Tile[] = useMemo(() => {
    const builtin = APPS.filter((a) => a.id !== 'launchpad' && isInternalAppShown(a.id)).map<Tile>((a) => ({
      key: `app:${a.id}`,
      name: a.name,
      keywords: a.keywords,
      icon: <AppIcon id={a.id} size={256} />,
      subject: builtinSubject(a.id),
      open: () => sys().launch(a.id),
    }));
    const ext = externalApps.map<Tile>((a) => ({
      key: `ext:${a.target}`,
      name: a.name,
      icon: <NativeAppIcon src={a.icon} size={256} app={fromExternal(a)} />,
      subject: fromExternal(a),
      // Its Dock tile bounces until the app's first window appears.
      open: () => void launchApp(a.target).catch((err: Error) => sys().notify({ appId: 'finder', title: `“${a.name}” couldn’t be opened`, body: err.message })),
    }));
    const all = [...builtin, ...ext];
    if (!q.trim()) return all.sort((a, b) => compareNames(a.name, b.name));
    return rankApps(q, all).map((r) => r.item);
  }, [externalApps, q]);

  const cols = scr.w < 1000 ? 5 : 7;
  const rows = scr.h < 700 ? 4 : 5;
  const perPage = cols * rows;
  const pages = Math.max(1, Math.ceil(tiles.length / perPage));
  const iconSize = Math.round(Math.min(96, scr.w / (cols * 1.9), (scr.h - 220) / (rows * 1.55)));

  const launch = (t: Tile) => {
    close();
    recordLaunch(t.key, q);
    t.open();
  };

  useEffect(() => setPage(0), [q]);
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (inputRef.current?.value) setQ('');
        else close();
      } else if (e.key === 'ArrowRight' && !inputRef.current?.value) setPage((p) => Math.min(pages - 1, p + 1));
      else if (e.key === 'ArrowLeft' && !inputRef.current?.value) setPage((p) => Math.max(0, p - 1));
      else if (e.key === 'Enter' && tiles[0] && inputRef.current?.value) launch(tiles[0]);
    };
    win.addEventListener('keydown', onKey, true);
    return () => win.removeEventListener('keydown', onKey, true);
  });

  const onWheel = (e: React.WheelEvent) => {
    const now = Date.now();
    if (now - wheelLock.current < 450) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(d) < 20) return;
    wheelLock.current = now;
    setPage((p) => Math.max(0, Math.min(pages - 1, p + (d > 0 ? 1 : -1))));
  };

  return (
    <div
      className={`launchpad${closing ? ' closing' : ''}${background ? ' has-bg' : ''}`}
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      onWheel={onWheel}
      data-testid="launchpad"
    >
      {background && <div className="lp-bg" style={{ background }} aria-hidden="true" />}
      <div className="lp-search" onPointerDown={(e) => e.stopPropagation()}>
        <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="5.8" cy="5.8" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M9.3 9.3l3.6 3.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search apps" spellCheck={false} />
      </div>
      <div className="lp-pages" style={{ transform: `translateX(${-page * 100}%)` }} onPointerDown={(e) => e.target === e.currentTarget && close()}>
        {Array.from({ length: pages }, (_, p) => (
          <div
            key={p}
            className="lp-page"
            style={{ left: `${p * 100}%`, gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}
            onPointerDown={(e) => e.target === e.currentTarget && close()}
          >
            {tiles.slice(p * perPage, (p + 1) * perPage).map((t, i) => (
              <button
                key={t.key}
                className="lp-tile"
                style={{ animationDelay: `${Math.min(i, 20) * 6}ms` }}
                onClick={() => launch(t)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const p = toScreen(winOf(e.currentTarget), e.clientX, e.clientY);
                  const more = iconMenuItems(t.subject);
                  sys().openContextMenu(p.x, p.y, [{ label: 'Open', action: () => launch(t) }, ...(more.length ? [{ separator: true as const }, ...more] : [])]);
                }}
              >
                <div className="lp-icon" style={{ width: iconSize, height: iconSize }}>
                  {t.icon}
                </div>
                <div className="lp-name">{t.name}</div>
              </button>
            ))}
          </div>
        ))}
      </div>
      {pages > 1 && (
        <div className="lp-dots">
          {Array.from({ length: pages }, (_, p) => (
            <button key={p} className={p === page ? 'on' : ''} onClick={() => setPage(p)} aria-label={`Page ${p + 1}`} />
          ))}
        </div>
      )}
    </div>
  );
}
