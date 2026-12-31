import type { NativeBridge } from '../native';
import type { FileSystem, FsEntry, SpecialDirs, Volume } from './types';

/** Real files on disk, through the Electron bridge. */
export class NativeFs implements FileSystem {
  readonly kind = 'native' as const;
  dirs: SpecialDirs = {
    home: '/',
    desktop: '/',
    documents: '/',
    downloads: '/',
    pictures: '/',
    music: '/',
    movies: '/',
    applications: '/Applications',
    trash: '/.Trash',
  };
  private loaded: Promise<void> | null = null;

  constructor(
    private bridge: NativeBridge,
    private apps: () => FsEntry[],
  ) {}

  ready(): Promise<void> {
    if (!this.loaded) {
      this.loaded = this.bridge.fs.dirs().then((d) => {
        this.dirs = { ...d, applications: '/Applications', trash: '/.Trash' };
      });
    }
    return this.loaded;
  }

  async list(path: string): Promise<FsEntry[]> {
    await this.ready();
    if (path === '/Applications') return this.apps();
    // The Recycle Bin has no listing API; Finder shows a hand-off instead.
    if (path === this.dirs.trash) return [];
    return this.bridge.fs.list(path);
  }
  async stat(path: string) {
    await this.ready();
    if (path === '/Applications' || path === this.dirs.trash) {
      return { name: path === '/Applications' ? 'Applications' : 'Trash', path, kind: 'dir' as const, size: 0, mtime: 0 };
    }
    if (path.startsWith('/Applications/')) return this.apps().find((a) => a.path === path) ?? null;
    return this.bridge.fs.stat(path);
  }
  readText(path: string) {
    return this.bridge.fs.readText(path);
  }
  async url(path: string) {
    return this.bridge.fs.url(path);
  }
  writeText(path: string, text: string) {
    return this.bridge.fs.writeText(path, text);
  }
  writeDataUrl(path: string, dataUrl: string) {
    return this.bridge.fs.writeDataUrl(path, dataUrl);
  }
  mkdir(path: string) {
    return this.bridge.fs.mkdir(path);
  }
  rename(from: string, to: string) {
    return this.bridge.fs.rename(from, to);
  }
  copy(from: string, to: string) {
    return this.bridge.fs.copy(from, to);
  }
  trash(path: string) {
    return this.bridge.fs.trash(path);
  }
  async putBack(): Promise<void> {
    throw new Error('Use the Recycle Bin to restore items.');
  }
  async emptyTrash(): Promise<void> {
    await this.bridge.shell.openRecycleBin();
  }
  volumes(): Promise<Volume[]> {
    return this.bridge.fs.volumes();
  }
  search(query: string, limit: number) {
    return this.bridge.fs.search(query, limit);
  }
}
