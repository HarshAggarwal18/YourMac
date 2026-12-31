import { basename, dirname, isInside, join, normalize, uniqueName } from './path';
import type { FileSystem, FsEntry, SpecialDirs, Volume } from './types';

/** Stored tree. Short keys keep the persisted JSON small. */
export type Node =
  | { t: 'd'; c: Record<string, Node>; m: number; from?: string }
  | { t: 'f'; d: string; e: 'text' | 'url'; m: number; from?: string };

export interface MemoryFsOptions {
  home: string;
  load?: () => Promise<Node | undefined>;
  save?: (root: Node) => Promise<void>;
  seed?: (fs: MemoryFs) => Promise<void>;
  apps?: () => FsEntry[];
  /** Upper bound on stored bytes, roughly. Browsers allow far more in IndexedDB. */
  quota?: number;
}

export class FsError extends Error {
  constructor(
    public code: 'ENOENT' | 'EEXIST' | 'ENOTDIR' | 'EISDIR' | 'EINVAL' | 'EPERM' | 'ENOSPC',
    message: string,
  ) {
    super(message);
  }
}

function sizeOf(n: Node): number {
  if (n.t === 'd') return Object.values(n.c).reduce((s, c) => s + sizeOf(c), 0);
  if (n.e === 'text') return new TextEncoder().encode(n.d).length;
  const comma = n.d.indexOf(',');
  return Math.floor(((n.d.length - comma - 1) * 3) / 4);
}

function clone(n: Node): Node {
  return JSON.parse(JSON.stringify(n)) as Node;
}

export class MemoryFs implements FileSystem {
  readonly kind = 'virtual' as const;
  readonly dirs: SpecialDirs;
  private root: Node = { t: 'd', c: {}, m: Date.now() };
  private loaded: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** True while seeding, so the seed's own writes don't wait for ready(). */
  private initializing = false;

  constructor(private opts: MemoryFsOptions) {
    const h = opts.home;
    this.dirs = {
      home: h,
      desktop: join(h, 'Desktop'),
      documents: join(h, 'Documents'),
      downloads: join(h, 'Downloads'),
      pictures: join(h, 'Pictures'),
      music: join(h, 'Music'),
      movies: join(h, 'Movies'),
      applications: '/Applications',
      trash: join(h, '.Trash'),
    };
  }

  ready(): Promise<void> {
    if (this.initializing) return Promise.resolve();
    if (!this.loaded) {
      this.loaded = (async () => {
        const stored = await this.opts.load?.().catch(() => undefined);
        if (stored && stored.t === 'd') {
          this.root = stored;
        } else {
          for (const d of Object.values(this.dirs)) {
            if (d !== '/Applications') this.ensureDir(d);
          }
          this.initializing = true;
          try {
            await this.opts.seed?.(this);
          } finally {
            this.initializing = false;
          }
          this.flush();
        }
        for (const d of Object.values(this.dirs)) {
          if (d !== '/Applications') this.ensureDir(d);
        }
      })();
    }
    return this.loaded;
  }

  // ---------- internals ----------

  private find(path: string): Node | null {
    const p = normalize(path);
    if (p === '/') return this.root;
    let node: Node = this.root;
    for (const seg of p.split('/').filter(Boolean)) {
      if (node.t !== 'd') return null;
      const next: Node | undefined = node.c[seg];
      if (!next) return null;
      node = next;
    }
    return node;
  }

  private dirNode(path: string): Extract<Node, { t: 'd' }> {
    const n = this.find(path);
    if (!n) throw new FsError('ENOENT', `No such file or directory: ${path}`);
    if (n.t !== 'd') throw new FsError('ENOTDIR', `Not a directory: ${path}`);
    return n;
  }

  private ensureDir(path: string) {
    let node = this.root as Extract<Node, { t: 'd' }>;
    for (const seg of normalize(path).split('/').filter(Boolean)) {
      let next = node.c[seg];
      if (!next) {
        next = { t: 'd', c: {}, m: Date.now() };
        node.c[seg] = next;
      }
      if (next.t !== 'd') throw new FsError('ENOTDIR', `Not a directory: ${path}`);
      node = next;
    }
  }

  private guardApps(path: string) {
    if (isInside(path, '/Applications')) throw new FsError('EPERM', 'Applications are part of the system.');
  }

  private entry(path: string, n: Node): FsEntry {
    const name = basename(path);
    return {
      name,
      path: normalize(path),
      kind: n.t === 'd' ? 'dir' : 'file',
      size: n.t === 'd' ? 0 : sizeOf(n),
      mtime: n.m,
      hidden: name.startsWith('.'),
      trashedFrom: n.from,
    };
  }

  private touch(path: string) {
    const parent = this.find(dirname(path));
    if (parent) parent.m = Date.now();
    this.flush();
  }

  private flush() {
    if (!this.opts.save) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.opts.save?.(this.root);
    }, 250);
  }

  private put(path: string, node: Node) {
    this.guardApps(path);
    const parent = this.dirNode(dirname(path));
    const name = basename(path);
    const existing = parent.c[name];
    if (existing && existing.t === 'd') throw new FsError('EISDIR', `Is a directory: ${path}`);
    if (this.opts.quota) {
      const total = sizeOf(this.root) - (existing ? sizeOf(existing) : 0) + sizeOf(node);
      if (total > this.opts.quota) throw new FsError('ENOSPC', 'Your disk is full.');
    }
    parent.c[name] = node;
    this.touch(path);
  }

  // ---------- FileSystem ----------

  async list(path: string): Promise<FsEntry[]> {
    await this.ready();
    const p = normalize(path);
    if (p === '/Applications') return this.opts.apps?.() ?? [];
    const dir = this.dirNode(p);
    const out = Object.entries(dir.c).map(([name, n]) => this.entry(join(p, name), n));
    if (p === '/') {
      if (!dir.c.Applications) {
        out.push({ name: 'Applications', path: '/Applications', kind: 'dir', size: 0, mtime: dir.m });
      }
    }
    return out;
  }

  async stat(path: string): Promise<FsEntry | null> {
    await this.ready();
    const p = normalize(path);
    if (p === '/Applications') return { name: 'Applications', path: p, kind: 'dir', size: 0, mtime: 0 };
    if (isInside(p, '/Applications')) return (this.opts.apps?.() ?? []).find((e) => e.path === p) ?? null;
    const n = this.find(p);
    return n ? this.entry(p, n) : null;
  }

  async readText(path: string): Promise<string> {
    await this.ready();
    const n = this.find(path);
    if (!n) throw new FsError('ENOENT', `No such file or directory: ${path}`);
    if (n.t === 'd') throw new FsError('EISDIR', `Is a directory: ${path}`);
    if (n.e === 'text') return n.d;
    const comma = n.d.indexOf(',');
    const meta = n.d.slice(0, comma);
    const body = n.d.slice(comma + 1);
    if (meta.includes(';base64')) {
      const bin = atob(body);
      const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(body);
  }

  async url(path: string): Promise<string> {
    await this.ready();
    const n = this.find(path);
    if (!n || n.t === 'd') throw new FsError('ENOENT', `No such file: ${path}`);
    if (n.e === 'url') return n.d;
    const mime = path.endsWith('.svg') ? 'image/svg+xml' : 'text/plain;charset=utf-8';
    return `data:${mime},${encodeURIComponent(n.d)}`;
  }

  async writeText(path: string, text: string): Promise<void> {
    await this.ready();
    this.put(path, { t: 'f', d: text, e: 'text', m: Date.now() });
  }

  async writeDataUrl(path: string, dataUrl: string): Promise<void> {
    await this.ready();
    if (!dataUrl.startsWith('data:')) throw new FsError('EINVAL', 'Expected a data URL.');
    this.put(path, { t: 'f', d: dataUrl, e: 'url', m: Date.now() });
  }

  async mkdir(path: string): Promise<void> {
    await this.ready();
    this.guardApps(path);
    const parent = this.dirNode(dirname(path));
    const name = basename(path);
    if (parent.c[name]) throw new FsError('EEXIST', `“${name}” already exists.`);
    parent.c[name] = { t: 'd', c: {}, m: Date.now() };
    this.touch(path);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.ready();
    this.guardApps(from);
    this.guardApps(to);
    const src = normalize(from);
    const dst = normalize(to);
    if (src === dst) return;
    if (isInside(dst, src)) throw new FsError('EINVAL', 'Can’t move a folder into itself.');
    const sp = this.dirNode(dirname(src));
    const node = sp.c[basename(src)];
    if (!node) throw new FsError('ENOENT', `No such file or directory: ${from}`);
    const dp = this.dirNode(dirname(dst));
    if (dp.c[basename(dst)]) throw new FsError('EEXIST', `“${basename(dst)}” already exists.`);
    delete sp.c[basename(src)];
    dp.c[basename(dst)] = node;
    node.m = Date.now();
    this.touch(src);
    this.touch(dst);
  }

  async copy(from: string, to: string): Promise<void> {
    await this.ready();
    this.guardApps(to);
    const node = this.find(from);
    if (!node) throw new FsError('ENOENT', `No such file or directory: ${from}`);
    if (isInside(to, from)) throw new FsError('EINVAL', 'Can’t copy a folder into itself.');
    const dp = this.dirNode(dirname(to));
    if (dp.c[basename(to)]) throw new FsError('EEXIST', `“${basename(to)}” already exists.`);
    const copy = clone(node);
    delete copy.from;
    copy.m = Date.now();
    dp.c[basename(to)] = copy;
    this.touch(to);
  }

  async trash(path: string): Promise<void> {
    await this.ready();
    const p = normalize(path);
    this.guardApps(p);
    if (Object.values(this.dirs).includes(p)) throw new FsError('EPERM', 'This folder is required by the system.');
    const parent = this.dirNode(dirname(p));
    const node = parent.c[basename(p)];
    if (!node) throw new FsError('ENOENT', `No such file or directory: ${path}`);
    if (isInside(p, this.dirs.trash)) {
      delete parent.c[basename(p)];
      this.touch(p);
      return;
    }
    const trash = this.dirNode(this.dirs.trash);
    const name = uniqueName(basename(p), Object.keys(trash.c));
    delete parent.c[basename(p)];
    node.from = p;
    trash.c[name] = node;
    this.touch(p);
    this.touch(join(this.dirs.trash, name));
  }

  async putBack(path: string): Promise<void> {
    await this.ready();
    const node = this.find(path);
    if (!node?.from) throw new FsError('EINVAL', 'The original location is unknown.');
    const target = node.from;
    this.ensureDir(dirname(target));
    const dp = this.dirNode(dirname(target));
    const name = uniqueName(basename(target), Object.keys(dp.c));
    await this.rename(path, join(dirname(target), name));
    delete node.from;
  }

  async emptyTrash(): Promise<void> {
    await this.ready();
    const trash = this.dirNode(this.dirs.trash);
    trash.c = {};
    this.touch(join(this.dirs.trash, 'x'));
  }

  async volumes(): Promise<Volume[]> {
    await this.ready();
    const used = sizeOf(this.root);
    const total = this.opts.quota ?? 256e9;
    return [{ name: 'YourMac HD', path: '/', total, free: Math.max(0, total - used) }];
  }

  async search(query: string, limit: number): Promise<FsEntry[]> {
    await this.ready();
    const q = query.toLowerCase();
    const out: FsEntry[] = [];
    const walk = (path: string, n: Node) => {
      if (out.length >= limit || n.t !== 'd') return;
      for (const [name, child] of Object.entries(n.c)) {
        if (name.startsWith('.')) continue;
        const p = join(path, name);
        if (name.toLowerCase().includes(q)) out.push(this.entry(p, child));
        if (out.length >= limit) return;
        walk(p, child);
      }
    };
    const home = this.find(this.dirs.home);
    if (home) walk(this.dirs.home, home);
    return out;
  }

  /** Synchronous total, for tests and the About window. */
  usedBytes(): number {
    return sizeOf(this.root);
  }
}
