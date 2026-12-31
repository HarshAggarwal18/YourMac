import { appForExtension } from '../apps/registry';
import { fs, paths, type FsEntry } from '../system/fs';
import { native } from '../system/native';
import { sys } from '../system/store';

/** Open a file, folder or application the way Finder would. */
export function openEntry(e: Pick<FsEntry, 'path' | 'kind' | 'app' | 'external' | 'name'>, inFinderWindow?: (path: string) => void) {
  const s = sys();
  if (e.app) {
    s.launch(e.app);
    return;
  }
  if (e.external) {
    void native?.apps.launch(e.external);
    return;
  }
  if (e.kind === 'dir') {
    if (inFinderWindow) inFinderWindow(e.path);
    else s.openWindow('finder', { path: e.path });
    return;
  }
  const ext = paths.extname(e.name);
  const app = appForExtension(ext);
  if (app) {
    s.launch(app.id, { path: e.path });
    return;
  }
  if (native) {
    void native.shell.openPath(e.path);
    return;
  }
  s.showAlert({
    appId: 'finder',
    title: `There is no application set to open the document “${e.name}”.`,
    message: 'Choose an application to open it with.',
    buttons: [
      { label: 'Cancel' },
      { label: 'Text Editor', action: () => s.launch('textedit', { path: e.path }) },
      { label: 'Preview', primary: true, action: () => s.launch('preview', { path: e.path }) },
    ],
  });
}

export function revealInFinder(path: string) {
  sys().openWindow('finder', { path: paths.dirname(path), select: path });
}

export async function newFolderIn(dir: string): Promise<string> {
  const names = (await fs.list(dir)).map((e) => e.name);
  const name = paths.uniqueName('untitled folder', names);
  const p = paths.join(dir, name);
  await fs.mkdir(p);
  return p;
}
