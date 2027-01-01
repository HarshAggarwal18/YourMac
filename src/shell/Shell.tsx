import { lazy, Suspense, useEffect } from 'react';
import { installKeyboard } from '../system/keyboard';
import { useSystem } from '../system/store';
import { DesktopIcons } from './DesktopIcons';
import { Dock } from './Dock';
import { AlertHost, ContextMenuHost, ForceQuit, ScreenFilter, Toasts } from './Hosts';
import { MenuBar } from './MenuBar';
import { Wallpaper } from './Wallpaper';
import { WindowLayer } from './WindowLayer';

const Overlays = lazy(() => import('./overlays/index'));

/** The desktop session: everything you see after logging in. */
export function Shell() {
  const phase = useSystem((s) => s.phase);
  useEffect(() => installKeyboard(), []);
  // Alarms and timers ring even when the Clock window isn't open.
  useEffect(() => {
    const saved = localStorage.getItem('yourmac.clock');
    if (saved && /"(alarms|timers)":\[\{/.test(saved)) void import('../apps/clock/store').then((m) => m.startClockWatcher());
  }, []);
  return (
    <div className="shell" style={{ position: 'fixed', inset: 0, overflow: 'hidden' }} aria-hidden={phase !== 'desktop'}>
      <Wallpaper />
      <DesktopIcons />
      <WindowLayer />
      <Dock />
      <MenuBar />
      <Suspense fallback={null}>
        <Overlays />
      </Suspense>
      <ForceQuit />
      <Toasts />
      <ContextMenuHost />
      <AlertHost />
    </div>
  );
}

export { ScreenFilter };
