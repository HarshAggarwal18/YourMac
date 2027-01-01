import { useEffect, useState } from 'react';
import { appFor, appForExtension } from '../../apps/registry';
import { AUDIO_EXT, formatSize, fs, IMAGE_EXT, kindOf, paths, TEXT_EXT, VIDEO_EXT, type FsEntry } from '../../system/fs';
import { sys, useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import { entryIcon } from '../DesktopIcons';
import { openEntry } from '../open';

/** Space-bar preview of files, folders, images, text, audio and video. */
export function QuickLook() {
  const ql = useSystem((s) => s.quickLook);
  const [entry, setEntry] = useState<FsEntry | null>(null);
  const [content, setContent] = useState<{ kind: 'text' | 'image' | 'audio' | 'video' | 'dir' | 'none'; value?: string; count?: number }>({ kind: 'none' });
  const path = ql ? ql.paths[ql.index] : null;
  const win = useSurfaceWindow();

  useEffect(() => {
    if (!path) return;
    let alive = true;
    setContent({ kind: 'none' });
    void (async () => {
      const e = await fs.stat(path);
      if (!alive) return;
      setEntry(e);
      if (!e) return;
      const ext = paths.extname(e.name);
      if (e.kind === 'dir') {
        const list = await fs.list(path).catch(() => []);
        if (alive) setContent({ kind: 'dir', count: list.filter((x) => !x.hidden).length });
      } else if (IMAGE_EXT.includes(ext)) setContent({ kind: 'image', value: await fs.url(path) });
      else if (AUDIO_EXT.includes(ext)) setContent({ kind: 'audio', value: await fs.url(path) });
      else if (VIDEO_EXT.includes(ext)) setContent({ kind: 'video', value: await fs.url(path) });
      else if (TEXT_EXT.includes(ext) && e.size < 2_000_000) {
        const t = await fs.readText(path).catch(() => '');
        if (alive) setContent({ kind: 'text', value: t.slice(0, 100_000) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [path]);

  useEffect(() => {
    if (!ql) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        sys().setQuickLook(null);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        sys().setQuickLook({ ...ql, index: (ql.index + 1) % ql.paths.length });
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        sys().setQuickLook({ ...ql, index: (ql.index - 1 + ql.paths.length) % ql.paths.length });
      }
    };
    win.addEventListener('keydown', onKey, true);
    return () => win.removeEventListener('keydown', onKey, true);
  }, [ql, win]);

  if (!ql || !entry) return null;
  const opener = entry.app ? appFor(entry.app) : entry.kind === 'dir' ? appFor('finder') : appForExtension(paths.extname(entry.name));
  return (
    <div className="ql-backdrop" onPointerDown={() => sys().setQuickLook(null)}>
      <div className={`quicklook ql-${content.kind}`} onPointerDown={(e) => e.stopPropagation()} data-testid="quicklook">
        <div className="ql-bar">
          <button className="ql-close" onClick={() => sys().setQuickLook(null)} aria-label="Close">
            ×
          </button>
          <div className="ql-title">
            {entry.name}
            {ql.paths.length > 1 && (
              <span className="muted">
                {' '}
                — {ql.index + 1} of {ql.paths.length}
              </span>
            )}
          </div>
          <button
            className="ql-open"
            onClick={() => {
              sys().setQuickLook(null);
              openEntry(entry);
            }}
          >
            Open with {opener?.name ?? 'Default App'}
          </button>
        </div>
        <div className="ql-body">
          {content.kind === 'image' && <img src={content.value} alt={entry.name} />}
          {content.kind === 'text' && <pre>{content.value}</pre>}
          {content.kind === 'audio' && <audio src={content.value} controls autoPlay />}
          {content.kind === 'video' && <video src={content.value} controls autoPlay />}
          {(content.kind === 'dir' || content.kind === 'none') && (
            <div className="ql-info">
              {entryIcon(entry, 160)}
              <div className="ql-name">{entry.name}</div>
              <div className="muted">
                {kindOf(entry)}
                {content.kind === 'dir' ? ` · ${content.count} items` : entry.kind === 'file' ? ` · ${formatSize(entry.size)}` : ''}
              </div>
              {entry.mtime > 0 && <div className="muted">Modified {new Date(entry.mtime).toLocaleString()}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
