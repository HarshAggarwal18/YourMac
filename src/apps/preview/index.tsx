import { RotateCcw, RotateCw, Share, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { canAccept, dragPaths } from '../../shell/dnd';
import { revealInFinder, setDesktopPicture } from '../../shell/open';
import { fs, IMAGE_EXT, VIDEO_EXT, paths } from '../../system/fs';
import { useAppMenus } from '../../system/menus';
import { sys } from '../../system/store';
import { toScreen, winOf } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './preview.css';

type Fit = 'fit' | number;

export default function Preview({ windowId, props }: AppProps) {
  const win = useWindow();
  const [path, setPath] = useState<string | null>(typeof props.path === 'string' ? props.path : null);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Fit>('fit');
  const [rotation, setRotation] = useState(0);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [siblings, setSiblings] = useState<string[]>([]);
  const [dropping, setDropping] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const ext = path ? paths.extname(path) : '';
  const isVideo = VIDEO_EXT.includes(ext);
  const isPdf = ext === 'pdf';

  useEffect(() => {
    if (typeof props.path === 'string') setPath(props.path);
  }, [props.path]);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    let blobUrl: string | null = null;
    setSrc(null);
    setError(null);
    setNatural(null);
    setZoom('fit');
    setRotation(0);
    fs.url(path)
      .then(async (u) => {
        // Chromium won't show a PDF from a data: URL in a frame; a blob: URL works.
        if (isPdf && u.startsWith('data:')) {
          blobUrl = URL.createObjectURL(await (await fetch(u)).blob());
          u = blobUrl;
        }
        if (alive) setSrc(u);
      })
      .catch((e) => alive && setError(String(e?.message ?? e)));
    void fs
      .list(paths.dirname(path))
      .then((list) => alive && setSiblings(list.filter((e) => e.kind === 'file' && IMAGE_EXT.includes(paths.extname(e.name))).map((e) => e.path).sort()))
      .catch(() => undefined);
    return () => {
      alive = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [path, isPdf]);

  const name = path ? paths.basename(path) : 'Preview';
  const idx = path ? siblings.indexOf(path) : -1;
  useEffect(() => {
    win.setTitle(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const fitScale = () => {
    const el = stage.current;
    if (!el || !natural) return 1;
    const rotated = rotation % 180 !== 0;
    const w = rotated ? natural.h : natural.w;
    const h = rotated ? natural.w : natural.h;
    return Math.min(1, (el.clientWidth - 40) / w, (el.clientHeight - 40) / h);
  };
  const scale = zoom === 'fit' ? fitScale() : zoom;
  const zoomBy = (f: number) => setZoom(Math.max(0.05, Math.min(16, (zoom === 'fit' ? fitScale() : zoom) * f)));
  const step = (d: number) => {
    if (idx < 0 || siblings.length < 2) return;
    setPath(siblings[(idx + d + siblings.length) % siblings.length]);
  };

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'Close Window', shortcut: '⌘W', action: () => win.close() },
          { separator: true },
          { label: 'Show in Finder', disabled: !path, action: () => path && revealInFinder(path) },
          { label: 'Set Desktop Picture', disabled: !path || isVideo || isPdf, action: () => path && void setDesktopPicture(path) },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Actual Size', shortcut: '⌘0', action: () => setZoom(1) },
          { label: 'Zoom to Fit', shortcut: '⌘9', action: () => setZoom('fit') },
          { label: 'Zoom In', shortcut: '⌘+', action: () => zoomBy(1.25) },
          { label: 'Zoom Out', shortcut: '⌘-', action: () => zoomBy(0.8) },
        ],
      },
      {
        title: 'Tools',
        items: [
          { label: 'Rotate Left', shortcut: '⌘L', disabled: isVideo || isPdf, action: () => setRotation((r) => r - 90) },
          { label: 'Rotate Right', shortcut: '⌘R', disabled: isVideo || isPdf, action: () => setRotation((r) => r + 90) },
        ],
      },
      {
        title: 'Go',
        items: [
          { label: 'Previous', shortcut: '←', disabled: siblings.length < 2, action: () => step(-1) },
          { label: 'Next', shortcut: '→', disabled: siblings.length < 2, action: () => step(1) },
        ],
      },
    ],
    [path, zoom, natural, siblings, isVideo, isPdf],
  );

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
  };

  const image = !isVideo && !isPdf;
  return (
    <div className="preview app-col" data-testid="preview" tabIndex={0} onKeyDown={onKey}>
      <div className="app-toolbar with-lights pv-toolbar" data-drag>
        <div className="tb-title" data-drag>
          {name}
          {siblings.length > 1 && idx >= 0 && (
            <span className="tb-subtitle">
              {' '}
              {idx + 1} of {siblings.length}
            </span>
          )}
        </div>
        <div className="tb-spacer" data-drag />
        {image && (
          <>
            <button className="tb-btn" onClick={() => zoomBy(0.8)} disabled={!src} aria-label="Zoom out" title="Zoom Out">
              <ZoomOut size={17} />
            </button>
            <button className="tb-btn" onClick={() => zoomBy(1.25)} disabled={!src} aria-label="Zoom in" title="Zoom In">
              <ZoomIn size={17} />
            </button>
            <button className="tb-btn" onClick={() => setRotation((r) => r - 90)} disabled={!src} aria-label="Rotate left" title="Rotate Left">
              <RotateCcw size={16} />
            </button>
            <button className="tb-btn" onClick={() => setRotation((r) => r + 90)} disabled={!src} aria-label="Rotate right" title="Rotate Right">
              <RotateCw size={16} />
            </button>
          </>
        )}
        <button
          className="tb-btn"
          disabled={!path}
          aria-label="Share"
          title="Share"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const p = toScreen(winOf(e.currentTarget), r.left, r.bottom + 4);
            sys().openContextMenu(p.x, p.y, [
              { label: 'Show in Finder', action: () => path && revealInFinder(path) },
              { label: 'Set Desktop Picture', disabled: !image, action: () => path && void setDesktopPicture(path) },
              { label: 'Open in Browser', disabled: !src, action: () => src && sys().launch('browser', { url: src }) },
            ]);
          }}
        >
          <Share size={16} />
        </button>
      </div>
      <div
        ref={stage}
        className={`pv-stage${dropping ? ' drop' : ''}${zoom !== 'fit' ? ' zoomed' : ''}`}
        onDoubleClick={() => setZoom(zoom === 'fit' ? 1 : 'fit')}
        onDragOver={(e) => {
          if (!canAccept(e)) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          setDropping(false);
          const p = dragPaths(e)[0];
          if (p) {
            e.preventDefault();
            setPath(p);
          }
        }}
      >
        {!path && (
          <div className="empty-state">
            <b>Drop an image, video or PDF here</b>
            <span>Or open one from Finder.</span>
          </div>
        )}
        {error && (
          <div className="empty-state">
            <b>The file “{name}” couldn’t be opened.</b>
            <span>{error}</span>
          </div>
        )}
        {src && image && (
          <img
            src={src}
            alt={name}
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 800, h: e.currentTarget.naturalHeight || 600 })}
            onError={() => setError('The image format isn’t supported.')}
            style={{
              width: natural ? natural.w * scale : undefined,
              height: natural ? natural.h * scale : undefined,
              transform: `rotate(${rotation}deg)`,
              visibility: natural ? 'visible' : 'hidden',
            }}
          />
        )}
        {src && isVideo && <video src={src} controls autoPlay className="pv-video" />}
        {src && isPdf && <iframe src={src} title={name} className="pv-pdf" />}
      </div>
    </div>
  );
}
