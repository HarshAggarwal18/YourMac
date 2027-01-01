import { appForExtension } from '../apps/registry';
import { launchApp } from '../system/appLaunch';
import { fs, paths, type FsEntry } from '../system/fs';
import { native } from '../system/native';
import { settings } from '../system/settings';
import { sys } from '../system/store';
import { saveCustomWallpaper } from '../system/wallpapers';

/** Open a file, folder or application the way Finder would. */
export function openEntry(e: Pick<FsEntry, 'path' | 'kind' | 'app' | 'external' | 'name'>, inFinderWindow?: (path: string) => void) {
  const s = sys();
  if (e.app) {
    s.launch(e.app);
    return;
  }
  if (e.external) {
    const name = e.name.replace(/\.(lnk|exe|url|appref-ms)$/i, '');
    void launchApp(e.external).catch((err: Error) => s.notify({ appId: 'finder', title: `“${name}” couldn’t be opened`, body: err.message }));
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

/** Use an image file as the desktop picture. */
export async function setDesktopPicture(path: string) {
  try {
    const url = await fs.url(path);
    let data = url;
    if (!url.startsWith('data:')) {
      const blob = await (await fetch(url)).blob();
      data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
    }
    await saveCustomWallpaper(data);
    settings().set({ wallpaper: 'custom' });
  } catch (err) {
    sys().notify({ appId: 'finder', title: 'Couldn’t set the desktop picture', body: String((err as Error).message ?? err) });
  }
}

/** Names of the special folders, for their icons. */
export function folderSymbol(path: string): string | undefined {
  const d = fs.dirs;
  if (path === d.home) return 'home';
  if (path === d.desktop) return 'desktop';
  if (path === d.documents) return 'documents';
  if (path === d.downloads) return 'downloads';
  if (path === d.pictures) return 'pictures';
  if (path === d.music) return 'music';
  if (path === d.movies) return 'movies';
  if (path === d.applications) return 'applications';
  return undefined;
}
