'use strict';
/*
 * Exposes `window.yourmac` (the NativeBridge in src/system/native.ts) to the
 * desktop page. Nothing else from Node or Electron reaches the page, and
 * <webview> guests never get this preload (see electron/main.cjs).
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const config = ipcRenderer.sendSync('yourmac:config');

/** Call the main process; a failure becomes an Error with a readable message. */
const call =
  (channel) =>
  async (...args) => {
    const res = await ipcRenderer.invoke(channel, ...args);
    if (!res || !res.ok) throw new Error((res && res.error) || 'Something went wrong');
    return res.value;
  };

const fileUrl = (p) => `yourmac-file://local${String(p).split('/').map(encodeURIComponent).join('/')}`;

const onDesktopEvent = (cb) => {
  const listener = (_event, evt) => cb(evt);
  ipcRenderer.on('desktop:event', listener);
  return () => ipcRenderer.removeListener('desktop:event', listener);
};

if (config) {
  contextBridge.exposeInMainWorld('yourmac', {
    platform: config.platform,
    mode: config.mode,
    shellAvailable: config.shellAvailable,
    shellSeen: config.shellSeen,
    fs: {
      dirs: call('fs:dirs'),
      list: call('fs:list'),
      stat: call('fs:stat'),
      readText: call('fs:readText'),
      writeText: call('fs:writeText'),
      writeDataUrl: call('fs:writeDataUrl'),
      mkdir: call('fs:mkdir'),
      rename: call('fs:rename'),
      copy: call('fs:copy'),
      trash: call('fs:trash'),
      volumes: call('fs:volumes'),
      search: call('fs:search'),
      url: fileUrl,
      pathForFile: (file) => {
        try {
          const host = webUtils.getPathForFile(file);
          return host ? ipcRenderer.sendSync('fs:toMac', host) : null;
        } catch {
          return null;
        }
      },
    },
    apps: {
      list: call('apps:list'),
      launch: call('apps:launch'),
      openWith: call('apps:openWith'),
      reveal: call('apps:reveal'),
      // The installed apps changed (the main process refreshes its list in the background).
      onChanged: (cb) => {
        const listener = (_event, list) => cb(list);
        ipcRenderer.on('apps:changed', listener);
        return () => ipcRenderer.removeListener('apps:changed', listener);
      },
    },
    shell: {
      openPath: call('shell:openPath'),
      openExternal: call('shell:openExternal'),
      showInExplorer: call('shell:showInExplorer'),
      openRecycleBin: call('shell:openRecycleBin'),
      run: call('shell:run'),
      kill: call('shell:kill'),
      onOutput: (cb) => {
        const listener = (_event, id, chunk) => cb(id, chunk);
        ipcRenderer.on('shell:output', listener);
        return () => ipcRenderer.removeListener('shell:output', listener);
      },
    },
    system: {
      info: call('system:info'),
      metrics: call('system:metrics'),
      endProcess: call('system:endProcess'),
      setBrightness: call('system:setBrightness'),
      openSettings: call('system:openSettings'),
      defaultBrowser: call('system:defaultBrowser'),
      setAppearance: call('system:appearance'),
    },
    window: {
      quit: call('window:quit'),
      capture: call('window:capture'),
      setKiosk: call('window:setKiosk'),
      paste: call('window:paste'),
    },
    // Shell mode (electron/desktop.cjs). These reject in classic mode.
    desktop: {
      setMode: call('desktop:setMode'),
      seen: call('desktop:seen'),
      info: call('desktop:info'),
      prepare: call('desktop:prepare'),
      surface: call('desktop:surface'),
      window: call('desktop:window'),
      appbar: call('desktop:appbar'),
      helper: call('desktop:helper'),
      taskbar: call('desktop:taskbar'),
      hotkeys: call('desktop:hotkeys'),
      hotkeysReset: call('desktop:hotkeysReset'),
      power: call('desktop:power'),
      captureScreen: call('desktop:captureScreen'),
      cursor: call('desktop:cursor'),
      icon: call('desktop:icon'),
      autostart: call('desktop:autostart'),
      onEvent: onDesktopEvent,
    },
    // Your own app icons (electron/icons.cjs). initial() is synchronous so custom icons show from the first frame.
    icons: {
      initial: () => {
        try {
          return ipcRenderer.sendSync('icons:initial') || null;
        } catch {
          return null;
        }
      },
      state: call('icons:state'),
      importImage: call('icons:importImage'),
      pickImage: call('icons:pickImage'),
      fromClipboard: call('icons:fromClipboard'),
      setOverride: call('icons:setOverride'),
      setPackOrder: call('icons:setPackOrder'),
      setPackEnabled: call('icons:setPackEnabled'),
      reset: call('icons:reset'),
      onChanged: (cb) => {
        const listener = (_event, snap) => cb(snap);
        ipcRenderer.on('icons:changed', listener);
        return () => ipcRenderer.removeListener('icons:changed', listener);
      },
    },
    // Icon and pointer packs (electron/packs.cjs, docs/packs.md). The main process opens the file dialog itself.
    packs: {
      list: call('packs:list'),
      import: call('packs:import'),
      remove: call('packs:remove'),
      export: call('packs:export'),
      onChanged: (cb) => {
        const listener = () => cb();
        ipcRenderer.on('packs:changed', listener);
        return () => ipcRenderer.removeListener('packs:changed', listener);
      },
      onProgress: (cb) => {
        const listener = (_event, p) => cb(p);
        ipcRenderer.on('packs:progress', listener);
        return () => ipcRenderer.removeListener('packs:progress', listener);
      },
    },
  });
}
