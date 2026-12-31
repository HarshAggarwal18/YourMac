import { createContext, useContext } from 'react';
import { useSystem } from './store';

export interface WindowCtx {
  id: string;
  appId: string;
}

export const WindowContext = createContext<WindowCtx | null>(null);

/** Access the window an app component is rendered in. */
export function useWindow() {
  const ctx = useContext(WindowContext);
  if (!ctx) throw new Error('useWindow() must be used inside a window');
  const focused = useSystem((s) => s.focusedId === ctx.id);
  const s = useSystem.getState();
  return {
    ...ctx,
    focused,
    setTitle: (t: string) => s.setTitle(ctx.id, t),
    close: () => s.close(ctx.id),
    setProps: (p: Record<string, unknown>) => s.setProps(ctx.id, p),
  };
}
