import { useEffect } from 'react';
import { power } from '../../system/power';
import { useSettings, type HotCornerAction } from '../../system/settings';
import { sys } from '../../system/store';
import { useSurfaceWindow, viewportOf } from '../../system/surface';

function run(action: HotCornerAction) {
  const s = sys();
  switch (action) {
    case 'mission':
      return s.toggleOverlay('mission');
    case 'launchpad':
      return s.toggleOverlay('launchpad');
    case 'desktop':
      return s.toggleOverlay('desktop');
    case 'notifications':
      return s.toggleOverlay('notifications');
    case 'spotlight':
      return s.toggleOverlay('spotlight');
    case 'lock':
      return power.lock();
    case 'sleep':
      return power.sleep();
  }
}

/** Trigger an action when the pointer rests in a screen corner. */
export function HotCorners() {
  const corners = useSettings((s) => s.hotCorners);
  const win = useSurfaceWindow();
  useEffect(() => {
    if (Object.values(corners).every((c) => c === 'none')) return;
    let armed: string | null = null;
    let fired: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onMove = (e: PointerEvent) => {
      if (e.buttons) return;
      const { w, h } = viewportOf(win);
      const e2 = 2;
      const corner =
        e.clientX <= e2 && e.clientY <= e2
          ? 'tl'
          : e.clientX >= w - e2 - 1 && e.clientY <= e2
            ? 'tr'
            : e.clientX <= e2 && e.clientY >= h - e2 - 1
              ? 'bl'
              : e.clientX >= w - e2 - 1 && e.clientY >= h - e2 - 1
                ? 'br'
                : null;
      if (corner !== armed) {
        armed = corner;
        if (timer) clearTimeout(timer);
        if (!corner) {
          fired = null;
          return;
        }
        if (corner === fired) return;
        timer = setTimeout(() => {
          const action = corners[corner as keyof typeof corners];
          if (action !== 'none' && sys().phase === 'desktop') {
            fired = corner;
            run(action);
          }
        }, 180);
      }
    };
    win.addEventListener('pointermove', onMove);
    return () => {
      win.removeEventListener('pointermove', onMove);
      if (timer) clearTimeout(timer);
    };
  }, [corners, win]);
  return null;
}
