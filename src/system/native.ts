/**
 * The desktop build (Electron) exposes this object on `window.yourmac`
 * from electron/preload.cjs. In a normal browser it is undefined and every
 * feature falls back to a browser implementation.
 */
import type { FsEntry, SpecialDirs, Volume } from './fs/types';

export interface ExternalApp {
  name: string;
  /** Path of the shortcut or executable. */
  target: string;
  icon?: string;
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

export interface NativeBridge {
  platform: 'win32' | 'linux' | 'darwin' | string;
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
    launch(target: string): Promise<string>;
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
