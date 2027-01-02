/**
 * The desktop build (Electron) exposes this object on `window.yourmac`
 * from electron/preload.cjs. In a normal browser it is undefined and every
 * feature falls back to a browser implementation.
 */
import type { FsEntry, SpecialDirs, Volume } from './fs/types';
import type { IconsBridge, PacksBridge } from '../icons/custom/types';

export interface ExternalApp {
  name: string;
  /**
   * What native.apps.launch takes: "shell:AppsFolder\<aumid>" for an entry of
   * Windows' Apps folder, else the absolute path of a shortcut or program.
   */
  target: string;
  /**
   * A URL for <img src>. Apps folder icons are drawn on first request and cached
   * on disk; once drawn, the URL carries what is in the picture (see
   * src/icons/iconFit.ts), so the same icon can come back with a query.
   */
  icon?: string;
  /** The program it starts, when known, to match running windows to apps. */
  exe?: string;
  /** The Windows app id (AppUserModelID), for Apps folder entries. */
  aumid?: string;
  /** Store package, desktop program, browser-installed web app, or a Start Menu shortcut. */
  kind?: 'packaged' | 'desktop' | 'web' | 'other' | 'shortcut';
}

/** The browser Windows opens https links with (from the registry). */
export interface DefaultBrowser {
  progId: string;
  exe: string | null;
  aumid: string | null;
}

export interface SystemInfo {
  platform: string;
  release: string;
  hostname: string;
  userName: string;
  cpuModel: string;
  cpuCount: number;
  totalMem: number;
  arch: string;
  version: string;
  /** Size of the system drive in bytes, when the host can report it. */
  disk?: { total: number; free: number };
}

export interface Metrics {
  /** Whole-system CPU load, 0–100. */
  cpu: number;
  /** Bytes. */
  memUsed: number;
  memTotal: number;
  /** Per process: cpu in percent of one core's time since the last sample, memory in bytes (working set). */
  processes: { name: string; pid: number; cpu: number; memory: number; threads?: number }[];
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: string;
  /** Device-independent pixels, in the same coordinate space as window.screenX. */
  bounds: Bounds;
  /** The part of the display apps may use, after YourMac's menu bar and Dock are reserved. */
  workArea: Bounds;
  scaleFactor: number;
  primary: boolean;
  label: string;
}

/** A top-level window of another Windows app, as the native helper reports it. */
export interface ExternalWindowInfo {
  hwnd: number;
  pid: number;
  title: string;
  exe: string;
  className: string;
  aumid: string | null;
  minimized: boolean;
  maximized: boolean;
  /** Physical pixels. */
  rect: { x: number; y: number; w: number; h: number };
  /** The same rectangle in DIPs (what window.screenX uses). Windows only. */
  bounds?: Bounds;
}

export type SurfaceMode = 'hidden' | 'passthrough' | 'capture' | 'focus' | 'show';

export type DesktopEvent =
  | { type: 'focus' | 'blur' | 'closed' | 'close-request' | 'titlebar-dblclick'; name: string }
  | { type: 'bounds'; name: string; bounds: Bounds; maximized: boolean }
  | { type: 'minimize' | 'restore' | 'maximize' | 'unmaximize' | 'enter-full-screen' | 'leave-full-screen'; name: string; bounds: Bounds }
  | { type: 'displays'; displays: DisplayInfo[] }
  | { type: 'helper'; event: string; data: any }
  | { type: 'helper-restarted' | 'helper-failed' | 'second-instance' };

/** Shell mode (electron/desktop.cjs). Every call rejects in classic mode. */
export interface DesktopBridge {
  setMode(mode: 'shell' | 'classic'): Promise<boolean>;
  seen(): Promise<boolean>;
  info(): Promise<{ displays: DisplayInfo[]; helper: boolean; menubarHeight: number; dockWindow: number; platform: string }>;
  prepare(name: string, opts: Record<string, unknown>): Promise<boolean>;
  surface(name: string, req: { mode?: SurfaceMode; bounds?: Bounds; focusable?: boolean }): Promise<boolean>;
  window(name: string, action: string, arg?: unknown): Promise<any>;
  appbar(id: string, spec: { displayId: string; edge: 'top' | 'bottom' | 'left' | 'right'; thickness: number } | null): Promise<Bounds | null>;
  helper(cmd: string, args?: Record<string, unknown>): Promise<any>;
  taskbar(hide: boolean, keepAtLogon?: boolean): Promise<{ visible: boolean; autoHide: boolean } | null>;
  hotkeys(config: { enabled: boolean; hotkeys?: Record<string, boolean> } | null): Promise<unknown>;
  hotkeysReset(): Promise<unknown>;
  power(action: 'lock' | 'sleep' | 'restart' | 'shutdown' | 'logout'): Promise<unknown>;
  captureScreen(displayId: string): Promise<string>;
  cursor(): Promise<{ x: number; y: number }>;
  /** The icon of a program file, as a data URL (null if Windows has none). */
  icon(path: string): Promise<string | null>;
  /** Open at sign-in. Resolves null where that is not possible (not installed, not Windows). */
  autostart(on?: boolean): Promise<boolean | null>;
  onEvent(cb: (evt: DesktopEvent) => void): () => void;
}

export interface NativeBridge {
  platform: 'win32' | 'linux' | 'darwin' | string;
  /** 'shell' when YourMac is the desktop, 'classic' for one full-screen window. */
  mode?: 'shell' | 'classic';
  /** Whether this build can run shell mode (Windows with the native helper). */
  shellAvailable?: boolean;
  /** Whether the person has already seen the shell-mode explanation. */
  shellSeen?: boolean;
  desktop?: DesktopBridge;
  /** Your own app icons (electron/icons.cjs). */
  icons?: IconsBridge;
  /** Icon and pointer packs (electron/packs.cjs, docs/packs.md). */
  packs?: PacksBridge;
  fs: {
    dirs(): Promise<SpecialDirs>;
    list(path: string): Promise<FsEntry[]>;
    stat(path: string): Promise<FsEntry | null>;
    readText(path: string): Promise<string>;
    writeText(path: string, text: string): Promise<void>;
    writeDataUrl(path: string, dataUrl: string): Promise<void>;
    mkdir(path: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    copy(from: string, to: string): Promise<void>;
    trash(path: string): Promise<void>;
    volumes(): Promise<Volume[]>;
    search(query: string, limit: number): Promise<FsEntry[]>;
    /** URL served by the app's own file protocol. */
    url(path: string): string;
    /** The YourMac path of a file dropped from Windows Explorer, if it has one. */
    pathForFile(file: File): string | null;
  };
  apps: {
    list(): Promise<ExternalApp[]>;
    /** Accepts an ExternalApp target, "shell:AppsFolder" (the folder itself) or "ms-settings:<page>". */
    launch(target: string): Promise<string>;
    /** The installed apps changed; receives the new list. */
    onChanged(cb: (apps: ExternalApp[]) => void): () => void;
    /**
     * Opens files with an installed app (dropping them on its Dock tile).
     * `target` is an ExternalApp target from the current list; `paths` are
     * YourMac paths (see fs.pathForFile for files from File Explorer). Windows only.
     */
    openWith(target: string, paths: string[]): Promise<boolean>;
    /** Shows an app's program file (an absolute .exe path) in File Explorer. */
    reveal(exe: string): Promise<boolean>;
  };
  shell: {
    openPath(path: string): Promise<string>;
    openExternal(url: string): Promise<void>;
    showInExplorer(path: string): Promise<void>;
    openRecycleBin(): Promise<void>;
    run(id: string, command: string, cwd: string): Promise<number>;
    kill(id: string): Promise<void>;
    onOutput(cb: (id: string, chunk: string) => void): () => void;
  };
  system: {
    info(): Promise<SystemInfo>;
    metrics(): Promise<Metrics>;
    /** End a host process. Resolves false if Windows refused. */
    endProcess(pid: number): Promise<boolean>;
    setBrightness(value: number): Promise<boolean>;
    openSettings(page: string): Promise<void>;
    /** Resolves null outside Windows or when Windows has no https handler on record. */
    defaultBrowser(): Promise<DefaultBrowser | null>;
    /** YourMac's Light/Dark choice for its own native windows (title bars, acrylic tint); 'auto' follows Windows. */
    setAppearance?(mode: 'light' | 'dark' | 'auto'): Promise<boolean>;
  };
  window: {
    quit(): Promise<void>;
    capture(): Promise<string>;
    setKiosk(on: boolean): Promise<void>;
    paste(): Promise<void>;
  };
}

declare global {
  interface Window {
    yourmac?: NativeBridge;
  }
}

export const native: NativeBridge | null = typeof window !== 'undefined' ? (window.yourmac ?? null) : null;
export const isDesktopApp = native !== null;
/** YourMac is the Windows desktop: every window is a real native window. */
export const isShellMode = native?.mode === 'shell' && !!native.desktop;
/** The desktop app on Windows (classic or shell mode): the person's real apps stand in for YourMac's copies. */
export const isWindowsApp = native?.platform === 'win32';
