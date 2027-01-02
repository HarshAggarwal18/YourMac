/**
 * The app switcher in shell mode: YourMac's apps and other apps together, in
 * the order they were last used. The helper reports the keys (Alt+Tab held,
 * Tab to step, release to switch), so it works whichever app is in front.
 */
import { create } from 'zustand';
import { appFor } from '../../apps/registry';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { fromExtApp } from '../../icons/custom/subject';
import { runningApps, sys, useSystem } from '../../system/store';
import { activateApp, appKeyOf, externalApps, focusWindow, hideApp, iconOf, minimizeApp, quitApp, useExternal, useExternalApps, type ExtApp } from './external';

type Item = { kind: 'internal'; key: string; appId: string } | { kind: 'external'; key: string; app: ExtApp };

interface SwitcherState {
  open: boolean;
  index: number;
  items: Item[];
  /** App keys ('int:<appId>' or 'ext:<key>'), most recent first. */
  recent: string[];
  start(reverse: boolean): void;
  step(delta: number): void;
  select(i: number): void;
  commit(): Promise<void>;
  cancel(): void;
  action(a: string): Promise<void>;
  cycleWindows(): void;
}

function currentItems(recent: string[]): Item[] {
  const s = sys();
  const internal: Item[] = runningApps(s)
    .filter((id) => appFor(id) && !appFor(id)?.overlay)
    .map((appId) => ({ kind: 'internal', key: `int:${appId}`, appId }));
  const external: Item[] = externalApps().map((app) => ({ kind: 'external', key: `ext:${app.key}`, app }));
  const rank = new Map(recent.map((k, i) => [k, i]));
  // Unknown apps keep their own order after the known ones; Finder is always there.
  return [...internal, ...external].sort((a, b) => (rank.get(a.key) ?? 1e6) - (rank.get(b.key) ?? 1e6));
}

export const useSwitcher = create<SwitcherState>()((set, get) => ({
  open: false,
  index: 0,
  items: [],
  recent: [],

  start(reverse) {
    const items = currentItems(get().recent);
    if (!items.length) return;
    const n = items.length;
    set({ open: true, items, index: n > 1 ? (reverse ? n - 1 : 1) : 0 });
    sys().setOverlay('switcher');
  },
  step(delta) {
    const { items, index, open } = get();
    if (!open || !items.length) return;
    set({ index: (index + delta + items.length) % items.length });
  },
  select(i) {
    set({ index: i });
  },
  async commit() {
    const { items, index, open } = get();
    if (!open) return;
    set({ open: false });
    if (sys().overlay === 'switcher') sys().setOverlay(null);
    const it = items[index];
    if (!it) return;
    if (it.kind === 'internal') sys().activate(it.appId);
    else await activateApp(it.app, false);
  },
  cancel() {
    set({ open: false });
    if (sys().overlay === 'switcher') sys().setOverlay(null);
  },
  async action(a) {
    const { items, index } = get();
    const it = items[index];
    if (!it) return;
    if (it.kind === 'internal') {
      if (a === 'quit' && it.appId !== 'finder') sys().quitApp(it.appId);
      else if (a === 'hide') sys().hideApp(it.appId);
      else if (a === 'minimize') Object.values(sys().windows).filter((w) => w.appId === it.appId).forEach((w) => sys().minimize(w.id));
    } else if (a === 'quit') await quitApp(it.app);
    else if (a === 'hide') await hideApp(it.app);
    else if (a === 'minimize') await minimizeApp(it.app);
    // The list changes under the switcher: rebuild it, keeping the position.
    const next = currentItems(get().recent);
    set({ items: next, index: Math.min(index, Math.max(0, next.length - 1)) });
  },
  cycleWindows() {
    const s = sys();
    const front = useExternal.getState().front;
    if (front !== null) {
      const app = externalApps().find((x) => x.windows.some((w) => w.hwnd === front));
      const list = app?.windows.filter((w) => !w.minimized) ?? [];
      // Least recent of the app's windows comes forward, like ⌘`.
      if (list.length > 1) void focusWindow(list[list.length - 1].hwnd);
      return;
    }
    const focused = s.focusedId ? s.windows[s.focusedId] : null;
    if (!focused) return;
    const mine = s.order.map((id) => s.windows[id]).filter((w) => w && w.appId === focused.appId && w.phase === 'open' && !w.hidden);
    if (mine.length > 1) s.focus(mine[0].id);
  },
}));

/** Keeps the recency list up to date from focus changes on both sides. */
export function startRecency(): () => void {
  const bump = (key: string) => {
    const r = useSwitcher.getState().recent;
    if (r[0] !== key) useSwitcher.setState({ recent: [key, ...r.filter((k) => k !== key)].slice(0, 200) });
  };
  const a = useSystem.subscribe((s, p) => {
    if (s.focusedId && s.focusedId !== p.focusedId) {
      const w = s.windows[s.focusedId];
      if (w) bump(`int:${w.appId}`);
    }
  });
  const b = useExternal.subscribe((s, p) => {
    if (s.front !== null && s.front !== p.front) {
      const w = s.windows[s.front];
      if (w) bump(`ext:${appKeyOf(w)}`);
    }
  });
  return () => {
    a();
    b();
  };
}

export function ShellSwitcher() {
  const { open, items, index } = useSwitcher();
  useExternalApps(); // re-render as icons arrive
  useExternal((s) => s.icons);
  if (!open) return null;
  const size = items.length > 10 ? 64 : 96;
  return (
    <div className="switcher-wrap">
      <div className="switcher" data-testid="app-switcher">
        {items.map((it, i) => {
          const name = it.kind === 'internal' ? appFor(it.appId)?.name : it.app.name;
          return (
            <button
              key={it.key}
              className={`sw-item${i === index ? ' on' : ''}`}
              onPointerEnter={() => useSwitcher.getState().select(i)}
              onClick={() => {
                useSwitcher.getState().select(i);
                void useSwitcher.getState().commit();
              }}
            >
              {it.kind === 'internal' ? <AppIcon id={it.appId} size={size} /> : <NativeAppIcon src={iconOf(it.app)} size={size} app={fromExtApp(it.app)} />}
              {i === index && <span className="sw-name">{name}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

