/**
 * Shell mode entry point. Runs in the hidden host page and opens everything
 * the person sees: per display a desktop, menu bar, Dock and overlay window,
 * plus one native window per YourMac window (see windows.tsx).
 */
import { useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { native, type DesktopEvent, type DisplayInfo } from '../../system/native';
import { useSettings } from '../../system/settings';
import { setWorkAreaProvider, useSystem } from '../../system/store';
import { registerSurface, SurfaceContext, type Surface, type SurfaceKind } from '../../system/surface';
import { useApplyTheme } from '../theme';
import { activeDisplay, setActiveDisplay, toRect, useDisplays } from './displays';
import { focusWindow, startExternal, useExternal } from './external';
import { startFocusKeeper } from './focus';
import { startGenie } from './genie';
import { setShellScreenshot, startHotkeys } from './hotkeys';
import { takeScreenshot } from './screenshot';
import { startRecency, useSwitcher } from './switcher';
import { forgetDocument, openNativeWindow } from './open';
import { DesktopSurface, DockSurface, dockWindowBounds, MENUBAR_HEIGHT, MenubarSurface, OverlaySurface } from './surfaces';
import { startWindowManager } from './windows';
import { startWindowsLook } from './windowsLook';
import { startPointer } from './pointer';
import { installKeyboard } from '../../system/keyboard';
import { startNativeIntegration } from '../../system/integration';

const desktop = () => native!.desktop!;

const KINDS: Exclude<SurfaceKind, 'classic' | 'window'>[] = ['desktop', 'menubar', 'dock', 'overlay'];
const COMPONENT = { desktop: DesktopSurface, menubar: MenubarSurface, dock: DockSurface, overlay: OverlaySurface };

interface Open {
  surface: Surface;
  root: Root;
  unregister: () => void;
}
const open = new Map<string, Open>(); // frame name -> surface

let helperRunning = false;

async function openSurface(kind: (typeof KINDS)[number], d: DisplayInfo) {
  const name = `surface:${kind}:${d.id}`;
  if (open.has(name)) return;
  const opts: Record<string, unknown> = {};
  if (kind === 'dock') opts.bounds = dockWindowBounds(d.id, useSettings.getState().dockPosition);
  const { win, root } = await openNativeWindow(name, opts, `YourMac ${kind}`, kind);
  const surface: Surface = { kind, displayId: d.id, win, name };
  const r = createRoot(root);
  const C = COMPONENT[kind];
  r.render(
    <SurfaceContext.Provider value={surface}>
      <C />
    </SurfaceContext.Provider>,
  );
  // The person is using the display they last clicked on.
  win.addEventListener('pointerdown', () => setActiveDisplay(d.id), true);
  open.set(name, { surface, root: r, unregister: registerSurface(surface) });
}

function closeSurface(name: string) {
  const o = open.get(name);
  if (!o) return;
  open.delete(name);
  o.unregister();
  forgetDocument(o.surface.win);
  o.root.unmount();
  o.surface.win.close();
}

async function syncDisplays(displays: DisplayInfo[]) {
  const prev = useDisplays.getState();
  useDisplays.getState().set({ displays });
  if (!displays.some((d) => d.id === prev.active)) setActiveDisplay(displays.find((d) => d.primary)?.id ?? displays[0]?.id);
  const wanted = new Set(displays.flatMap((d) => KINDS.map((k) => `surface:${k}:${d.id}`)));
  for (const name of [...open.keys()]) if (!wanted.has(name)) closeSurface(name);
  for (const d of displays) {
    // Desktop first, so it is the lowest; overlay last.
    for (const k of KINDS) await openSurface(k, d).catch((err) => console.error(`[shell] ${k} on ${d.id}`, err));
    if (helperRunning) {
      void desktop()
        .appbar(`menubar:${d.id}`, { displayId: d.id, edge: 'top', thickness: MENUBAR_HEIGHT })
        .catch((err: Error) => console.warn(`[shell] menu bar space: ${err.message}`));
    }
  }
  // Windows left on a display that went away move to the main one.
  const main = displays.find((d) => d.primary) ?? displays[0];
  if (main) {
    const s = useSystem.getState();
    const contains = (d: DisplayInfo, x: number, y: number) =>
      x >= d.bounds.x && x < d.bounds.x + d.bounds.width && y >= d.bounds.y && y < d.bounds.y + d.bounds.height;
    for (const w of Object.values(s.windows)) {
      if (displays.some((d) => contains(d, w.x + w.w / 2, w.y + 10))) continue;
      const a = main.workArea;
      s.setBounds(w.id, { x: a.x + 40, y: a.y + 20, w: Math.min(w.w, a.width - 80), h: Math.min(w.h, a.height - 40) });
    }
  }
}

/** Where new windows go: the work area of the display in use. */
function workArea() {
  const d = activeDisplay();
  if (!d) return { x: 0, y: MENUBAR_HEIGHT, w: window.screen.width, h: window.screen.height - MENUBAR_HEIGHT };
  if (helperRunning) return toRect(d.workArea);
  // Without the helper nothing reserves the menu bar and Dock: leave room for them.
  const st = useSettings.getState();
  const dock = st.dockAutohide ? 0 : st.dockSize + 18;
  const a = d.workArea;
  const top = Math.max(a.y, d.bounds.y + MENUBAR_HEIGHT);
  const r = { x: a.x, y: top, w: a.width, h: a.y + a.height - top };
  if (st.dockPosition === 'bottom') r.h -= dock;
  else if (st.dockPosition === 'left') {
    r.x += dock;
    r.w -= dock;
  } else r.w -= dock;
  return r;
}

/**
 * Hides the Windows taskbar while YourMac is the desktop, if the setting says so.
 * The helper records what it changed, and the main process, the helper's
 * watchdog and the uninstaller all put it back.
 */
function startTaskbar(): () => void {
  const apply = (hide: boolean) =>
    void desktop()
      .taskbar(hide)
      .catch((err: Error) => console.warn(`[shell] taskbar: ${err.message}`));
  apply(useSettings.getState().hideTaskbar);
  return useSettings.subscribe((s, p) => {
    if (s.hideTaskbar !== p.hideTaskbar) apply(s.hideTaskbar);
  });
}

async function start(): Promise<() => void> {
  if (import.meta.env.DEV) {
    // For driving shell mode from tests on the dev server only; never in a build.
    // genieLog: every "genie.done" / "genie.failed" from the helper, newest last, at most 20 (genie.ts).
    (window as unknown as { __yourmacDebug: unknown }).__yourmacDebug = {
      system: useSystem,
      settings: useSettings,
      displays: useDisplays,
      external: useExternal,
      switcher: useSwitcher,
      actions: { focusWindow },
      genieLog: [],
    };
  }
  const info = await desktop().info();
  helperRunning = info.helper;
  setWorkAreaProvider(workArea);
  // Windows is already logged in: no boot or lock screen of our own.
  useSystem.getState().setPhase('desktop');

  const offs: (() => void)[] = [];
  // The installed apps (Dock, Launchpad, Spotlight, the real apps that replace
  // built-in copies) and the user name. Screenshots are this host's own.
  offs.push(startNativeIntegration({ screenshots: false }));
  offs.push(
    desktop().onEvent((evt: DesktopEvent) => {
      if (evt.type === 'displays') void syncDisplays(evt.displays);
      else if (evt.type === 'helper-restarted') helperRunning = true;
      else if (evt.type === 'helper-failed') helperRunning = false;
    }),
  );
  await syncDisplays(info.displays);
  offs.push(startWindowManager());
  offs.push(installKeyboard());
  offs.push(startRecency());
  offs.push(startFocusKeeper(helperRunning));
  setShellScreenshot((kind) => void takeScreenshot(kind));
  if (helperRunning) {
    offs.push(startExternal());
    offs.push(startGenie());
    offs.push(startHotkeys());
    offs.push(startTaskbar());
    offs.push(startWindowsLook());
    offs.push(startPointer());
  }
  return () => {
    offs.forEach((f) => f());
    for (const name of [...open.keys()]) closeSurface(name);
    setWorkAreaProvider(null);
  };
}

/** Rendered by App in the host page instead of the classic desktop. Draws nothing itself. */
export function ShellHost() {
  useApplyTheme();
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void start().then(
      (s) => (cancelled ? s() : (stop = s)),
      (err) => console.error('[shell] could not start', err),
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
  return null;
}
