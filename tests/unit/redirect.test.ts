import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalApp, NativeBridge } from '../../src/system/native';

// The Windows desktop app as the renderer sees it: only the calls the redirect uses are real spies.
const calls: [string, ...unknown[]][] = [];
const spy =
  (name: string, result: unknown = undefined) =>
  async (...args: unknown[]) => {
    calls.push([name, ...args]);
    return result;
  };
const bridge = {
  platform: 'win32',
  mode: 'classic',
  apps: { list: spy('apps.list', []), launch: spy('apps.launch', ''), onChanged: () => () => undefined },
  shell: { openPath: spy('shell.openPath', ''), openExternal: spy('shell.openExternal'), showInExplorer: spy('shell.showInExplorer'), openRecycleBin: spy('shell.openRecycleBin') },
} as unknown as NativeBridge;

const AF = 'shell:AppsFolder\\';
const app = (name: string, aumid: string, exe?: string): ExternalApp => ({ name, aumid, target: AF + aumid, kind: exe ? 'desktop' : 'packaged', ...(exe ? { exe } : {}) });
const APPS = [
  app('Calculator', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'),
  app('File Explorer', 'Microsoft.Windows.Explorer'),
  app('Google Chrome', 'Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'),
  app('Settings', 'windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel'),
  app('Terminal', 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App'),
];

type Modules = {
  store: typeof import('../../src/system/store');
  real: typeof import('../../src/system/realApps');
  shown: typeof import('../../src/apps/availability');
  registry: typeof import('../../src/apps/registry');
  settings: typeof import('../../src/system/settings');
};
let m: Modules;

beforeAll(async () => {
  const data = new Map<string, string>();
  const localStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', { yourmac: bridge, innerWidth: 1440, innerHeight: 900, localStorage });
  vi.resetModules();
  m = {
    store: await import('../../src/system/store'),
    real: await import('../../src/system/realApps'),
    shown: await import('../../src/apps/availability'),
    registry: await import('../../src/apps/registry'),
    settings: await import('../../src/system/settings'),
  };
});

beforeEach(() => {
  calls.length = 0;
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('launch redirection in the Windows desktop app', () => {
  it('hides replaceable copies until the app list arrives', () => {
    expect(m.shown.isInternalAppShown('calculator')).toBe(false);
    expect(m.shown.isInternalAppShown('camera')).toBe(false);
    expect(m.shown.isInternalAppShown('launchpad')).toBe(true);
    expect(m.shown.isInternalAppShown('settings')).toBe(true);
    expect(m.registry.APP_MAP.settings.name).toBe('YourMac Settings');
  });

  it('applies the Windows Dock and shows copies with no real app once the list loads', () => {
    expect(m.settings.useSettings.getState().dockPinned).toEqual(m.settings.DEFAULT_DOCK);
    m.real.setDefaultBrowser({ progId: 'ChromeHTML', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', aumid: null });
    m.store.sys().setExternalApps(APPS);
    m.real.appsLoaded();
    expect(m.settings.useSettings.getState().dockPinned).toEqual([`ext:${AF}Microsoft.Windows.Explorer`, 'launchpad', `ext:${AF}Chrome`, `ext:${AF}windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel`, `ext:${AF}Microsoft.WindowsTerminal_8wekyb3d8bbwe!App`]);
    expect(m.shown.isInternalAppShown('calculator')).toBe(false);
    // No Camera app in the list: YourMac's own Camera is back.
    expect(m.shown.isInternalAppShown('camera')).toBe(true);
    expect(m.store.runningApps(m.store.sys())).not.toContain('finder');
  });

  it('opens the real app, file, folder or link instead of a built-in window', async () => {
    const s = m.store.sys();
    s.launch('calculator');
    s.launch('finder', { path: '/Users/me/Documents' });
    s.openWindow('finder', { path: '/Users/me', select: '/Users/me/a.txt' });
    s.launch('preview', { path: '/Users/me/Desktop/Screenshot.png' });
    s.launch('browser', { url: 'https://example.org/' });
    s.launch('finder', { path: '/.Trash' });
    s.activate('terminal');
    await settle();
    // Launches without a document wait for the app list first, so the order is not fixed.
    const want = [
      ['apps.launch', `${AF}Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`],
      ['shell.openPath', '/Users/me/Documents'],
      ['shell.showInExplorer', '/Users/me/a.txt'],
      // No Photos in the list: the screenshot still goes to Windows' default app, not YourMac's Preview.
      ['shell.openPath', '/Users/me/Desktop/Screenshot.png'],
      ['shell.openExternal', 'https://example.org/'],
      ['shell.openRecycleBin'],
      ['apps.launch', `${AF}Microsoft.WindowsTerminal_8wekyb3d8bbwe!App`],
    ];
    expect(calls).toHaveLength(want.length);
    expect(calls).toEqual(expect.arrayContaining(want));
    expect(Object.keys(s.windows)).toHaveLength(0);
  });

  it('keeps YourMac’s own apps and copies with no real equivalent', async () => {
    const s = m.store.sys();
    s.launch('settings');
    s.launch('camera');
    await settle();
    expect(calls).toEqual([]);
    expect(Object.values(m.store.sys().windows).map((w) => w.appId).sort()).toEqual(['camera', 'settings']);
  });
});
