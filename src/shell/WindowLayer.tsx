import { useSystem } from '../system/store';
import { useShell } from './shellState';
import { Window } from './Window';

/** All windows of all spaces. DOM order is stable; stacking uses z-index. */
export function WindowLayer() {
  const windows = useSystem((s) => s.windows);
  const order = useSystem((s) => s.order);
  const snap = useShell((s) => s.snap);
  const ids = Object.keys(windows);
  return (
    <div className="window-layer" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {snap && <div className="snap-preview" style={{ left: snap.x, top: snap.y, width: snap.w, height: snap.h }} />}
      {ids.map((id) => (
        <div key={id} style={{ pointerEvents: 'auto' }}>
          <Window win={windows[id]} z={10 + order.indexOf(id)} />
        </div>
      ))}
    </div>
  );
}
