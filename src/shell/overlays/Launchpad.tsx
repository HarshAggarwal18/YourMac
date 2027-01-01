import { useEffect, useMemo, useRef, useState } from 'react';
import { APPS } from '../../apps/registry';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { native } from '../../system/native';
import { score } from '../../system/search';
import { sys, useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import { usePresence } from '../usePresence';
import { useScreen } from '../useScreen';

interface Tile {
  key: string;
  name: string;
  icon: React.ReactNode;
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
  const close = () => sys().setOverlay(null);

  const tiles: Tile[] = useMemo(() => {
    const builtin = APPS.filter((a) => !a.hidden && a.id !== 'launchpad').map<Tile>((a) => ({
      key: a.id,
      name: a.name,
      icon: <AppIcon id={a.id} size={256} />,
      open: () => sys().launch(a.id),
    }));
    const ext = [...externalApps]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map<Tile>((a) => ({ key: a.target, name: a.name, icon: <NativeAppIcon src={a.icon} size={256} />, open: () => void native?.apps.launch(a.target) }));
    const all = [...builtin, ...ext];
    if (!q.trim()) return all;
    return all
      .map((t) => ({ t, s: score(q, t.name) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.t);
  }, [externalApps, q]);

  const cols = scr.w < 1000 ? 5 : 7;
  const rows = scr.h < 700 ? 4 : 5;
  const perPage = cols * rows;
  const pages = Math.max(1, Math.ceil(tiles.length / perPage));
  const iconSize = Math.round(Math.min(96, scr.w / (cols * 1.9), (scr.h - 220) / (rows * 1.55)));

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
      else if (e.key === 'Enter' && tiles[0] && inputRef.current?.value) {
        close();
        tiles[0].open();
      }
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
    <div className={`launchpad${closing ? ' closing' : ''}`} onPointerDown={(e) => e.target === e.currentTarget && close()} onWheel={onWheel} data-testid="launchpad">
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
                onClick={() => {
                  close();
                  t.open();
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
