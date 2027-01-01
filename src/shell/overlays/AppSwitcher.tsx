import { useEffect, useRef, useState } from 'react';
import { appFor } from '../../apps/registry';
import { AppIcon } from '../../icons/AppIcon';
import { runningApps, sys, useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';

/**
 * ⌘Tab: hold Control (⌘ on a Mac), press Tab to step through running apps,
 * release to switch. Ctrl+` also works in browsers that reserve Ctrl+Tab.
 */
export function AppSwitcher() {
  const open = useSystem((s) => s.overlay === 'switcher');
  const order = useSystem((s) => s.order);
  const windows = useSystem((s) => s.windows);
  const [index, setIndex] = useState(1);
  const apps = runningApps({ order, windows });
  const appsRef = useRef(apps);
  appsRef.current = apps;
  const indexRef = useRef(index);
  indexRef.current = index;
  const win = useSurfaceWindow();

  useEffect(() => {
    const mod = (e: KeyboardEvent) => e.ctrlKey || e.metaKey;
    const isTrigger = (e: KeyboardEvent) => mod(e) && (e.key === 'Tab' || e.code === 'Backquote');
    const onDown = (e: KeyboardEvent) => {
      const s = sys();
      if (s.phase !== 'desktop') return;
      if (isTrigger(e)) {
        e.preventDefault();
        e.stopPropagation();
        const n = appsRef.current.length;
        if (s.overlay !== 'switcher') {
          // Nothing to switch to: on Windows File Explorer stands in for Finder, which is then not always running.
          if (s.overlay || !n) return;
          s.setOverlay('switcher');
          setIndex(n > 1 ? (e.shiftKey ? n - 1 : 1) : 0);
        } else {
          setIndex((i) => (e.shiftKey ? (i - 1 + n) % n : (i + 1) % n));
        }
        return;
      }
      if (s.overlay !== 'switcher') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        s.setOverlay(null);
      } else if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % appsRef.current.length);
      else if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + appsRef.current.length) % appsRef.current.length);
      else if (e.key.toLowerCase() === 'q' && mod(e)) {
        e.preventDefault();
        const id = appsRef.current[indexRef.current];
        if (id && id !== 'finder') s.quitApp(id);
      } else if (e.key.toLowerCase() === 'h' && mod(e)) {
        e.preventDefault();
        const id = appsRef.current[indexRef.current];
        if (id) s.hideApp(id);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      const s = sys();
      if (s.overlay !== 'switcher') return;
      if (e.key === 'Control' || e.key === 'Meta') {
        const id = appsRef.current[indexRef.current];
        s.setOverlay(null);
        if (id) s.activate(id);
      }
    };
    win.addEventListener('keydown', onDown, true);
    win.addEventListener('keyup', onUp, true);
    return () => {
      win.removeEventListener('keydown', onDown, true);
      win.removeEventListener('keyup', onUp, true);
    };
  }, [win]);

  if (!open) return null;
  const size = apps.length > 10 ? 64 : 96;
  return (
    <div className="switcher-wrap">
      <div className="switcher" data-testid="app-switcher">
        {apps.map((id, i) => (
          <button
            key={id}
            className={`sw-item${i === index ? ' on' : ''}`}
            onPointerEnter={() => setIndex(i)}
            onClick={() => {
              sys().setOverlay(null);
              sys().activate(id);
            }}
          >
            <AppIcon id={id} size={size} />
            {i === index && <span className="sw-name">{appFor(id)?.name}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
