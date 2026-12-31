import { fs, paths } from '../system/fs';
import { native } from '../system/native';
import { sys } from '../system/store';

/** MIME type that carries YourMac file paths during a drag. */
export const PATHS_MIME = 'application/x-yourmac-paths';

export function setDragPaths(e: React.DragEvent, list: string[]) {
  e.dataTransfer.setData(PATHS_MIME, JSON.stringify(list));
  e.dataTransfer.setData('text/plain', list.join('\n'));
  e.dataTransfer.effectAllowed = 'copyMove';
}

/** Whether a drag carries something a folder can accept. */
export function canAccept(e: React.DragEvent | DragEvent): boolean {
  const types = e.dataTransfer?.types ?? [];
  return types.includes(PATHS_MIME) || types.includes('Files');
}

export function dragPaths(e: React.DragEvent | DragEvent): string[] {
  const raw = e.dataTransfer?.getData(PATHS_MIME);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as string[];
  } catch {
    return [];
  }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

async function freeName(dir: string, name: string): Promise<string> {
  const taken = (await fs.list(dir)).map((e) => e.name);
  return paths.uniqueName(name, taken);
}

/**
 * Move (or, with copy, duplicate) dragged items into a folder, and import
 * files dropped from the host system. Returns the new paths.
 */
export async function dropInto(dir: string, e: React.DragEvent | DragEvent, copy = false): Promise<string[]> {
  const out: string[] = [];
  const internal = dragPaths(e);
  const fail = (err: unknown) => sys().notify({ appId: 'finder', title: 'The operation can’t be completed', body: String((err as Error)?.message ?? err) });
  if (internal.length) {
    for (const p of internal) {
      if (paths.dirname(p) === dir && !copy) continue;
      if (p === dir || paths.isInside(dir, p)) continue;
      try {
        const to = paths.join(dir, await freeName(dir, paths.basename(p)));
        if (copy || p.startsWith('/Applications/')) await fs.copy(p, to);
        else await fs.rename(p, to);
        out.push(to);
      } catch (err) {
        fail(err);
      }
    }
    return out;
  }
  const files = Array.from(e.dataTransfer?.files ?? []);
  for (const f of files) {
    try {
      const to = paths.join(dir, await freeName(dir, f.name));
      const src = native?.fs.pathForFile(f);
      if (src) await fs.copy(src, to);
      else await fs.writeDataUrl(to, await readAsDataUrl(f));
      out.push(to);
    } catch (err) {
      fail(err);
    }
  }
  return out;
}
