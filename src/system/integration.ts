import { setExternalApps } from './fs';
import { fs, paths } from './fs';
import { setScreenshotHandler } from './keyboard';
import { isWindowsApp, native, type ExternalApp } from './native';
import { applyWindowsDock, appsLoaded, setDefaultBrowser } from './realApps';
import { useSettings } from './settings';
import { sys, useSystem } from './store';

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

function flash() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:400000;pointer-events:none;transition:opacity .4s';
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 450);
  });
}

/**
 * Wires desktop-app features (real apps, user name, screenshots) when available.
 * The classic app takes screenshots of its own window here; shell mode has its
 * own screenshots (src/shell/native/screenshot.tsx) and passes false.
 */
export function startNativeIntegration({ screenshots = true }: { screenshots?: boolean } = {}): () => void {
  if (screenshots) {
    setScreenshotHandler(async () => {
      if (!native) {
        sys().notify({ appId: 'camera', title: 'Screenshots need the desktop app', body: 'In a browser, use your system’s screenshot tool.' });
        return;
      }
      try {
        const data = await native.window.capture();
        flash();
        const name = `Screenshot ${stamp()}.png`;
        await fs.ready();
        const path = paths.join(fs.dirs.desktop, name);
        await fs.writeDataUrl(path, data);
        sys().notify({ appId: 'preview', title: 'Screenshot saved', body: name, action: () => sys().launch('preview', { path }) });
      } catch (err) {
        sys().notify({ appId: 'preview', title: 'Couldn’t take a screenshot', body: String((err as Error).message) });
      }
    });
  }

  if (!native) return () => undefined;
  let cancelled = false;
  void native.system.info().then((info) => {
    const s = useSettings.getState();
    if (!cancelled && s.userName === 'Guest' && info.userName) {
      const pretty = info.userName.charAt(0).toUpperCase() + info.userName.slice(1);
      s.set({ userName: pretty });
    }
  });
  const stopApps = startInstalledApps();
  return () => {
    cancelled = true;
    stopApps();
  };
}

/**
 * Keeps the installed Windows (or Linux) apps in the store, the /Applications
 * folder and the real-app mapping (src/system/realApps.ts) up to date.
 */
function startInstalledApps(): () => void {
  const bridge = native!;
  let live = true;
  let last = '';
  const apply = (apps: ExternalApp[]) => {
    const sig = JSON.stringify(apps);
    if (!live || sig === last) return;
    last = sig;
    sys().setExternalApps(apps);
    setExternalApps(
      apps.map((a) => ({
        name: a.name,
        path: `/Applications/${a.name}`,
        kind: 'file' as const,
        size: 0,
        mtime: 0,
        external: a.target,
        icon: a.icon,
      })),
    );
    appsLoaded();
  };
  // The default browser decides what stands in for the built-in Browser; it can change with the apps.
  const browser = () => (isWindowsApp ? bridge.system.defaultBrowser().catch(() => null) : Promise.resolve(null));
  void Promise.all([bridge.apps.list(), browser()])
    .then(([apps, b]) => {
      if (!live) return;
      setDefaultBrowser(b);
      apply(apps);
    })
    .catch((err: Error) => {
      console.warn(`[apps] ${err.message}`);
      // Without a list nothing is replaced: the built-in apps stay available.
      if (live) appsLoaded();
    });
  const offChanged = bridge.apps.onChanged((apps) => {
    void browser().then((b) => {
      if (!live) return;
      setDefaultBrowser(b);
      apply(apps);
    });
  });
  // Opening Launchpad or Spotlight asks again: the main process refreshes a
  // list that is a few minutes old in the background and reports any change.
  const offOverlay = useSystem.subscribe((st, prev) => {
    if (st.overlay === prev.overlay || (st.overlay !== 'launchpad' && st.overlay !== 'spotlight')) return;
    void bridge.apps
      .list()
      .then(apply)
      .catch(() => undefined);
  });
  // "Reset" in Settings brings back the browser build's Dock; swap in the real apps again.
  const offDock = useSettings.subscribe((st, prev) => {
    if (st.dockPinned !== prev.dockPinned) applyWindowsDock();
  });
  return () => {
    live = false;
    offChanged();
    offOverlay();
    offDock();
  };
}
