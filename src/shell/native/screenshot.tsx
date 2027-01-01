/**
 * Screenshots in shell mode, of the real screen (other apps included):
 *   Alt+Shift+3  the whole display under the pointer
 *   Alt+Shift+4  drag to choose an area (Esc cancels)
 *   Alt+Shift+5  the window in front
 * Saved to the Desktop as PNG, like a Mac.
 */
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { fs, paths } from '../../system/fs';
import { native } from '../../system/native';
import { sys } from '../../system/store';
import { useSurface } from '../../system/surface';
import { activeDisplay } from './displays';
import { useExternal } from './external';

const desktop = () => native!.desktop!;

interface AreaState {
  image: string | null;
  displayId: string | null;
  set: (p: Partial<Omit<AreaState, 'set'>>) => void;
}
export const useAreaShot = create<AreaState>()((set) => ({ image: null, displayId: null, set: (p) => set(p) }));

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

async function save(dataUrl: string) {
  const name = `Screenshot ${stamp()}.png`;
  await fs.ready();
  const path = paths.join(fs.dirs.desktop, name);
  await fs.writeDataUrl(path, dataUrl);
  sys().notify({ appId: 'preview', title: 'Screenshot saved', body: name, action: () => sys().launch('preview', { path }) });
}

const fail = (err: unknown) => sys().notify({ appId: 'preview', title: 'Couldn’t take a screenshot', body: String((err as Error)?.message ?? err) });

export async function takeScreenshot(kind: 'screen' | 'area' | 'window') {
  try {
    const d = activeDisplay();
    if (!d) return;
    if (kind === 'window') {
      const s = sys();
      const front = useExternal.getState().front;
      let url: string | undefined;
      if (front !== null) {
        const r = (await desktop().helper('window.snapshot', { hwnd: front, maxWidth: 4096, maxHeight: 4096 })) as { png: string };
        url = `data:image/png;base64,${r.png}`;
      } else if (s.focusedId) url = await desktop().window(`win:${s.focusedId}`, 'capture', 4096);
      if (!url) return;
      await save(url);
      return;
    }
    const image = await desktop().captureScreen(d.id);
    if (kind === 'screen') await save(image);
    else useAreaShot.getState().set({ image, displayId: d.id });
  } catch (err) {
    fail(err);
  }
}

/** The frozen screen with a crosshair: drag to choose what to keep. */
export function AreaShot() {
  const { image, displayId } = useAreaShot();
  const surface = useSurface();
  const win = surface.win;
  const [sel, setSel] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const img = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useAreaShot.getState().set({ image: null, displayId: null });
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [win]);

  if (!image || displayId !== surface.displayId) return null;

  const finish = async (r: { x: number; y: number; w: number; h: number }) => {
    useAreaShot.getState().set({ image: null, displayId: null });
    if (r.w < 4 || r.h < 4 || !img.current) return;
    // The capture is in physical pixels; the selection in this window's pixels.
    const k = img.current.naturalWidth / win.innerWidth;
    const canvas = win.document.createElement('canvas');
    canvas.width = Math.round(r.w * k);
    canvas.height = Math.round(r.h * k);
    canvas.getContext('2d')!.drawImage(img.current, r.x * k, r.y * k, r.w * k, r.h * k, 0, 0, canvas.width, canvas.height);
    await save(canvas.toDataURL('image/png')).catch(fail);
  };

  const rect = sel && { x: Math.min(sel.x0, sel.x1), y: Math.min(sel.y0, sel.y1), w: Math.abs(sel.x1 - sel.x0), h: Math.abs(sel.y1 - sel.y0) };
  return (
    <div
      className="area-shot"
      onPointerDown={(e) => {
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        setSel({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
      }}
      onPointerMove={(e) => sel && setSel({ ...sel, x1: e.clientX, y1: e.clientY })}
      onPointerUp={() => {
        if (rect) void finish(rect);
        setSel(null);
      }}
    >
      <img ref={img} src={image} alt="" draggable={false} />
      <div className="area-shade" />
      {rect && (
        <div className="area-sel" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <span className="area-size">
            {Math.round(rect.w)} × {Math.round(rect.h)}
          </span>
        </div>
      )}
    </div>
  );
}
