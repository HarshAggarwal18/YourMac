export interface FsEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size: number;
  mtime: number;
  /** Built-in app id for entries in /Applications. */
  app?: string;
  /** A native program or shortcut to launch (desktop build). */
  external?: string;
  /** Icon supplied by the host OS, as a data URL. */
  icon?: string;
  hidden?: boolean;
  /** Original location for items in the Trash. */
  trashedFrom?: string;
}

export interface Volume {
  name: string;
  path: string;
  free?: number;
  total?: number;
}

export interface SpecialDirs {
  home: string;
  desktop: string;
  documents: string;
  downloads: string;
  pictures: string;
  music: string;
  movies: string;
  applications: string;
  trash: string;
}

export interface FileSystem {
  readonly kind: 'virtual' | 'native';
  readonly dirs: SpecialDirs;
  ready(): Promise<void>;
  list(path: string): Promise<FsEntry[]>;
  stat(path: string): Promise<FsEntry | null>;
  readText(path: string): Promise<string>;
  /** A URL that an <img>, <audio> or <video> element can load. */
  url(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<void>;
  writeDataUrl(path: string, dataUrl: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  trash(path: string): Promise<void>;
  putBack(path: string): Promise<void>;
  emptyTrash(): Promise<void>;
  volumes(): Promise<Volume[]>;
  /** Search file names under the home folder. */
  search(query: string, limit: number): Promise<FsEntry[]>;
}

const KINDS: Record<string, string> = {
  txt: 'Plain Text Document',
  md: 'Markdown Document',
  rtf: 'Rich Text Document',
  html: 'HTML Document',
  json: 'JSON Document',
  js: 'JavaScript',
  ts: 'TypeScript',
  css: 'CSS Style Sheet',
  csv: 'CSV Document',
  png: 'PNG image',
  jpg: 'JPEG image',
  jpeg: 'JPEG image',
  gif: 'GIF image',
  webp: 'WebP image',
  svg: 'SVG image',
  bmp: 'BMP image',
  mp3: 'MP3 audio',
  wav: 'WAV audio',
  m4a: 'Apple MPEG-4 audio',
  ogg: 'Ogg audio',
  flac: 'FLAC audio',
  mp4: 'MPEG-4 movie',
  webm: 'WebM movie',
  mov: 'QuickTime movie',
  pdf: 'PDF Document',
  zip: 'ZIP archive',
  exe: 'Windows Application',
  lnk: 'Shortcut',
  app: 'Application',
};

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'];
export const TEXT_EXT = ['txt', 'md', 'json', 'js', 'ts', 'css', 'csv', 'html', 'log', 'xml', 'yml', 'yaml', 'ini', 'rtf'];
export const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'];
export const VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v'];

export function kindOf(e: Pick<FsEntry, 'kind' | 'name' | 'app' | 'external'>): string {
  if (e.app || e.external) return 'Application';
  if (e.kind === 'dir') return 'Folder';
  const ext = e.name.includes('.') ? e.name.split('.').pop()!.toLowerCase() : '';
  return KINDS[ext] ?? (ext ? `${ext.toUpperCase()} file` : 'Document');
}

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = -1;
  do {
    v /= 1000;
    u++;
  } while (v >= 1000 && u < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}
