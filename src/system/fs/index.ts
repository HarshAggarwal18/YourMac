import { get, set } from 'idb-keyval';
import { isInternalAppShown } from '../../apps/availability';
import { APPS } from '../../apps/registry';
import { native } from '../native';
import { MemoryFs, type Node } from './memory';
import { NativeFs } from './native';
import { dirname } from './path';
import { seedVirtualFs } from './seed';
import type { FileSystem, FsEntry } from './types';

export * from './types';
export * as paths from './path';

type Listener = (dirs: Set<string>) => void;
const listeners = new Set<Listener>();

/** Subscribe to changes. The callback receives the directories that changed. */
export function onFsChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function emit(...paths: string[]) {
  const dirs = new Set(paths.map(dirname));
  for (const p of paths) dirs.add(p);
  listeners.forEach((l) => l(dirs));
}

let externalApps: FsEntry[] = [];
export function setExternalApps(entries: FsEntry[]) {
  externalApps = entries;
  emit('/Applications/x');
}

/** YourMac's own apps, less the ones a real Windows app replaces in the desktop app. */
function builtinApps(): FsEntry[] {
  return APPS.filter((a) => isInternalAppShown(a.id)).map((a) => ({
    name: a.name,
    path: `/Applications/${a.name}.app`,
    kind: 'file' as const,
    size: 0,
    mtime: 0,
    app: a.id,
  }));
}

const appsProvider = () => [...builtinApps(), ...externalApps];

function createFs(): FileSystem {
  if (native) return new NativeFs(native, appsProvider);
  return new MemoryFs({
    home: '/Users/guest',
    load: () => get<Node>('yourmac.fs'),
    save: (root) => set('yourmac.fs', root),
    seed: seedVirtualFs,
    apps: appsProvider,
    quota: 512 * 1024 * 1024,
  });
}

const base = createFs();

/** The filesystem, with change notifications for every mutation. */
export const fs: FileSystem = {
  get kind() {
    return base.kind;
  },
  get dirs() {
    return base.dirs;
  },
  ready: () => base.ready(),
  list: (p) => base.list(p),
  stat: (p) => base.stat(p),
  readText: (p) => base.readText(p),
  url: (p) => base.url(p),
  volumes: () => base.volumes(),
  search: (q, n) => base.search(q, n),
  async writeText(p, t) {
    await base.writeText(p, t);
    emit(p);
  },
  async writeDataUrl(p, d) {
    await base.writeDataUrl(p, d);
    emit(p);
  },
  async mkdir(p) {
    await base.mkdir(p);
    emit(p);
  },
  async rename(a, b) {
    await base.rename(a, b);
    emit(a, b);
  },
  async copy(a, b) {
    await base.copy(a, b);
    emit(b);
  },
  async trash(p) {
    await base.trash(p);
    emit(p, base.dirs.trash + '/x');
  },
  async putBack(p) {
    await base.putBack(p);
    emit(p, base.dirs.home + '/x');
  },
  async emptyTrash() {
    await base.emptyTrash();
    emit(base.dirs.trash + '/x');
  },
};
