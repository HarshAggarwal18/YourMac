import { setExternalApps } from './fs';
import { fs, paths } from './fs';
import { setScreenshotHandler } from './keyboard';
import { native } from './native';
import { useSettings } from './settings';
import { sys } from './store';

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

/** Wires desktop-app features (real apps, user name, screenshots) when available. */
export function startNativeIntegration(): () => void {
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

  if (!native) return () => undefined;
  let cancelled = false;
  void native.system.info().then((info) => {
    const s = useSettings.getState();
    if (!cancelled && s.userName === 'Guest' && info.userName) {
      const pretty = info.userName.charAt(0).toUpperCase() + info.userName.slice(1);
      s.set({ userName: pretty });
    }
  });
  void native.apps.list().then((apps) => {
    if (cancelled) return;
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
  });
  return () => {
    cancelled = true;
  };
}
