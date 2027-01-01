import { FolderOpen, Mic2, Music2, Pause, Play, Repeat, Repeat1, Search, Shuffle, SkipBack, SkipForward, Square, Clock3, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { revealInFinder } from '../../shell/open';
import { canAccept, dropInto } from '../../shell/dnd';
import { fs, onFsChange, paths } from '../../system/fs';
import { useAppMenus } from '../../system/menus';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { eventPoint } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { trackFromPath, usePlayer, type Track } from './player';
import './music.css';

const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus', 'weba']);

interface LibTrack extends Track {
  added: number;
  size: number;
  ext: string;
}

type View = 'recent' | 'artists' | 'songs';

/** Recursively collect audio files under a folder. */
async function scan(dir: string, depth = 0, out: LibTrack[] = []): Promise<LibTrack[]> {
  if (depth > 5 || out.length > 5000) return out;
  let entries;
  try {
    entries = await fs.list(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.hidden) continue;
    if (e.kind === 'dir') await scan(e.path, depth + 1, out);
    else {
      const ext = paths.extname(e.path).toLowerCase();
      if (AUDIO.has(ext)) out.push({ ...trackFromPath(e.path), added: e.mtime, size: e.size, ext });
    }
  }
  return out;
}

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** A deterministic, original cover made from the artist and title. */
export function Artwork({ track, size }: { track?: Pick<Track, 'artist' | 'title'>; size: number }) {
  if (!track) {
    return (
      <div className="mu-art empty" style={{ width: size, height: size }}>
        <Music2 size={size * 0.42} />
      </div>
    );
  }
  let h = 0;
  for (const c of track.artist + track.title) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360;
  const b = (a + 40 + (h >> 8) % 80) % 360;
  return (
    <div
      className="mu-art"
      style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${a} 70% 58%), hsl(${b} 65% 38%))` }}
    >
      <Music2 size={size * 0.36} />
    </div>
  );
}

/** Durations are read from the files themselves, one at a time. */
const durations = new Map<string, number>();
function useDurations(tracks: LibTrack[]) {
  const [, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    void (async () => {
      for (const t of tracks) {
        if (!alive) return;
        if (durations.has(t.path)) continue;
        const d = await new Promise<number>((resolve) => {
          void fs.url(t.path).then((src) => {
            const a = new Audio();
            a.preload = 'metadata';
            const done = (v: number) => {
              a.removeAttribute('src');
              resolve(v);
            };
            a.onloadedmetadata = () => done(a.duration);
            a.onerror = () => done(NaN);
            window.setTimeout(() => done(NaN), 4000);
            a.src = src;
          }, () => resolve(NaN));
        });
        durations.set(t.path, d);
        bump((n) => n + 1);
      }
    })();
    return () => {
      alive = false;
    };
  }, [tracks]);
}

export default function Music({ windowId, props }: AppProps) {
  const win = useWindow();
  const player = usePlayer();
  const volume = useSettings((s) => s.volume);
  const muted = useSettings((s) => s.muted);
  const [library, setLibrary] = useState<LibTrack[] | null>(null);
  const [view, setView] = useState<View>('songs');
  const [artist, setArtist] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [sort, setSort] = useState<{ key: 'title' | 'artist' | 'time' | 'added'; dir: 1 | -1 }>({ key: 'title', dir: 1 });
  const fileInput = useRef<HTMLInputElement>(null);
  const musicDir = fs.dirs.music;

  const refresh = useCallback(async () => {
    const list = await scan(musicDir);
    setLibrary(list);
  }, [musicDir]);

  useEffect(() => {
    void refresh();
    return onFsChange((dirs) => {
      if ([...dirs].some((d) => d === musicDir || paths.isInside(d, musicDir))) void refresh();
    });
  }, [refresh, musicDir]);

  useDurations(library ?? []);

  // Opened with a file: play it.
  const openedPath = typeof props.path === 'string' ? props.path : null;
  useEffect(() => {
    if (!openedPath) return;
    const inLib = library?.findIndex((t) => t.path === openedPath) ?? -1;
    if (library && inLib >= 0) player.setQueue(library, inLib);
    else if (library) player.setQueue([trackFromPath(openedPath)], 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedPath, library === null]);

  const current = player.queue[player.index];
  useEffect(() => {
    win.setTitle(current && player.playing ? `${current.title} — ${current.artist}` : 'Music');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, player.playing]);

  const artists = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of library ?? []) m.set(t.artist, (m.get(t.artist) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [library]);

  const songs = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = (library ?? []).filter((t) => !q || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q));
    if (view === 'artists' && artist) list = list.filter((t) => t.artist === artist);
    const k = sort.key;
    return [...list].sort((a, b) => {
      const v =
        k === 'time' ? (durations.get(a.path) ?? 0) - (durations.get(b.path) ?? 0) : k === 'added' ? a.added - b.added : a[k].localeCompare(b[k]);
      return v * sort.dir;
    });
  }, [library, query, view, artist, sort]);

  const recent = useMemo(() => [...(library ?? [])].sort((a, b) => b.added - a.added).slice(0, 24), [library]);

  const play = (list: Track[], i: number) => player.setQueue(list, i);
  const setVolume = (v: number) => useSettings.getState().set({ volume: Math.max(0, Math.min(1, v)), muted: false });

  const importFiles = async (files: FileList) => {
    const dt = new DataTransfer();
    for (const f of Array.from(files)) dt.items.add(f);
    await dropInto(musicDir, { dataTransfer: dt } as DragEvent, true);
  };

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'Add to Library…', shortcut: '⌘O', action: () => fileInput.current?.click() },
          { label: 'Show Music Folder in Finder', action: () => revealInFinder(musicDir) },
          {
            label: 'Show in Finder',
            shortcut: '⇧⌘R',
            disabled: !selected && !current,
            action: () => revealInFinder((selected ?? current?.path)!),
          },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
        ],
      },
      {
        title: 'Controls',
        items: [
          { label: player.playing ? 'Pause' : 'Play', shortcut: 'Space', action: () => togglePlay() },
          { label: 'Stop', shortcut: '⌘.', disabled: !current, action: player.stop },
          { label: 'Next', shortcut: '⌘→', disabled: !current, action: player.next },
          { label: 'Previous', shortcut: '⌘←', disabled: !current, action: player.prev },
          { separator: true },
          { label: 'Increase Volume', shortcut: '⌘↑', action: () => setVolume(volume + 0.1) },
          { label: 'Decrease Volume', shortcut: '⌘↓', action: () => setVolume(volume - 0.1) },
          { separator: true },
          { label: 'Shuffle', checked: player.shuffle, action: () => player.setShuffle(!player.shuffle) },
          {
            label: 'Repeat',
            submenu: (['off', 'all', 'one'] as const).map((r) => ({
              label: r === 'off' ? 'Off' : r === 'all' ? 'All' : 'One',
              checked: player.repeat === r,
              action: () => usePlayer.setState({ repeat: r }),
            })),
          },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Recently Added', checked: view === 'recent', action: () => setView('recent') },
          { label: 'Artists', checked: view === 'artists', action: () => setView('artists') },
          { label: 'Songs', checked: view === 'songs', action: () => setView('songs') },
        ],
      },
    ],
    [player.playing, player.shuffle, player.repeat, current, selected, view, volume],
  );

  const togglePlay = () => {
    if (!player.queue.length && songs.length) play(songs, Math.max(0, songs.findIndex((t) => t.path === selected)));
    else player.toggle();
  };

  const progress = player.duration ? player.time / player.duration : 0;
  const VolIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const empty = library !== null && library.length === 0;

  const sortBy = (key: typeof sort.key) => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : 1 }));
  const arrow = (key: typeof sort.key) => (sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '');

  return (
    <div
      className={`app music${dropping ? ' dropping' : ''}`}
      data-testid="music"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input')) return;
        if (e.key === 'Enter' && selected) {
          const i = songs.findIndex((t) => t.path === selected);
          if (i >= 0) play(songs, i);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const i = songs.findIndex((t) => t.path === selected);
          const n = songs[Math.max(0, Math.min(songs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
          if (n) setSelected(n.path);
        }
      }}
      onDragOver={(e) => {
        if (!canAccept(e)) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        void dropInto(musicDir, e, true);
      }}
    >
      <nav className="app-sidebar mu-sidebar" data-drag>
        <label className="mu-search" data-no-drag>
          <Search size={13} />
          <input placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
        </label>
        <div className="sb-section">Library</div>
        <div className={`sb-item${view === 'recent' ? ' selected' : ''}`} onClick={() => setView('recent')}>
          <Clock3 size={15} /> Recently Added
        </div>
        <div className={`sb-item${view === 'artists' ? ' selected' : ''}`} onClick={() => setView('artists')}>
          <Mic2 size={15} /> Artists
        </div>
        <div className={`sb-item${view === 'songs' ? ' selected' : ''}`} onClick={() => setView('songs')}>
          <Music2 size={15} /> Songs
        </div>
        <div className="sb-section">Folders</div>
        <div className="sb-item" onClick={() => revealInFinder(musicDir)}>
          <FolderOpen size={15} /> Music
        </div>
      </nav>

      <section className="app-col mu-main">
        <header className="app-toolbar mu-toolbar" data-drag>
          <div className="mu-transport" data-no-drag>
            <button className={`tb-btn sm${player.shuffle ? ' active' : ''}`} title="Shuffle" onClick={() => player.setShuffle(!player.shuffle)}>
              <Shuffle size={14} />
            </button>
            <button className="tb-btn" title="Previous" onClick={player.prev} disabled={!current}>
              <SkipBack size={18} fill="currentColor" />
            </button>
            <button className="tb-btn big" title={player.playing ? 'Pause' : 'Play'} onClick={togglePlay} disabled={!current && !songs.length} data-testid="music-play">
              {player.playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
            </button>
            <button className="tb-btn" title="Next" onClick={player.next} disabled={!current}>
              <SkipForward size={18} fill="currentColor" />
            </button>
            <button className={`tb-btn sm${player.repeat !== 'off' ? ' active' : ''}`} title="Repeat" onClick={player.cycleRepeat}>
              {player.repeat === 'one' ? <Repeat1 size={14} /> : <Repeat size={14} />}
            </button>
          </div>

          <div className="mu-lcd" data-no-drag>
            <Artwork track={current} size={44} />
            <div className="mu-lcd-body">
              {current ? (
                <>
                  <div className="mu-lcd-title">{current.title}</div>
                  <div className="mu-lcd-artist">{current.artist}</div>
                  <div className="mu-lcd-progress">
                    <span>{fmt(player.time)}</span>
                    <input
                      type="range"
                      min={0}
                      max={player.duration || 1}
                      step={0.1}
                      value={player.time}
                      onChange={(e) => player.seek(Number(e.target.value))}
                      style={{ ['--p' as string]: `${progress * 100}%` }}
                      aria-label="Playback position"
                    />
                    <span>-{fmt(player.duration - player.time)}</span>
                  </div>
                </>
              ) : (
                <div className="mu-lcd-idle">
                  <Music2 size={18} />
                </div>
              )}
            </div>
            {current && (
              <button className="tb-btn sm" title="Stop" onClick={player.stop}>
                <Square size={11} fill="currentColor" />
              </button>
            )}
          </div>

          <div className="mu-volume" data-no-drag>
            <button className="tb-btn sm" onClick={() => useSettings.getState().set({ muted: !muted })} title={muted ? 'Unmute' : 'Mute'}>
              <VolIcon size={15} />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              style={{ ['--p' as string]: `${(muted ? 0 : volume) * 100}%` }}
              aria-label="Volume"
            />
          </div>
        </header>

        <div className="mu-content">
          {library === null ? (
            <div className="empty-state">Loading…</div>
          ) : empty ? (
            <div className="mu-empty">
              <div className="mu-empty-icon">
                <Music2 size={40} />
              </div>
              <h2>Your library is empty</h2>
              <p>Drag audio files here, or add them to the Music folder in Finder. Name files “Artist - Title” to fill in the artist.</p>
              <div className="mu-empty-buttons">
                <button className="btn primary" onClick={() => fileInput.current?.click()}>
                  Add Music…
                </button>
                <button className="btn" onClick={() => revealInFinder(musicDir)}>
                  Open Music Folder
                </button>
              </div>
            </div>
          ) : view === 'recent' && !query ? (
            <div className="mu-grid-wrap">
              <h1 className="mu-h1">Recently Added</h1>
              <div className="mu-grid">
                {recent.map((t, i) => (
                  <button key={t.path} className="mu-card" onDoubleClick={() => play(recent, i)} onClick={() => setSelected(t.path)}>
                    <div className="mu-card-art">
                      <Artwork track={t} size={150} />
                      <span className="mu-card-play" onClick={(e) => {
                        e.stopPropagation();
                        play(recent, i);
                      }}>
                        <Play size={16} fill="currentColor" />
                      </span>
                    </div>
                    <div className="mu-card-title">{t.title}</div>
                    <div className="mu-card-artist">{t.artist}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mu-split">
              {view === 'artists' && (
                <div className="mu-artists">
                  {artists.map(([name, n]) => (
                    <div key={name} className={`mu-artist${artist === name ? ' selected' : ''}`} onClick={() => setArtist(name)}>
                      <Artwork track={{ artist: name, title: '' }} size={34} />
                      <div>
                        <div>{name}</div>
                        <small>
                          {n} song{n === 1 ? '' : 's'}
                        </small>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="mu-table-wrap">
                {view === 'artists' && artist && <h1 className="mu-h1">{artist}</h1>}
                <table className="table mu-table">
                  <thead>
                    <tr>
                      <th style={{ width: 28 }} />
                      <th onClick={() => sortBy('title')}>Title{arrow('title')}</th>
                      <th onClick={() => sortBy('time')} style={{ width: 70, textAlign: 'right' }}>
                        Time{arrow('time')}
                      </th>
                      <th onClick={() => sortBy('artist')}>Artist{arrow('artist')}</th>
                      <th onClick={() => sortBy('added')} style={{ width: 120 }}>
                        Date Added{arrow('added')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {songs.map((t, i) => {
                      const isCur = current?.path === t.path;
                      return (
                        <tr
                          key={t.path}
                          className={`${selected === t.path ? 'selected' : ''}${isCur ? ' playing' : ''}`}
                          onClick={() => setSelected(t.path)}
                          onDoubleClick={() => play(songs, i)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelected(t.path);
                            const p = eventPoint(e.nativeEvent);
                            sys().openContextMenu(p.x, p.y, [
                              { label: 'Play', action: () => play(songs, i) },
                              {
                                label: 'Play Next',
                                action: () => {
                                  const q = [...player.queue];
                                  if (!q.length) return play([t], 0);
                                  q.splice(player.index + 1, 0, t);
                                  usePlayer.setState({ queue: q });
                                },
                              },
                              { separator: true },
                              { label: 'Show in Finder', action: () => revealInFinder(t.path) },
                              { label: 'Move to Trash', action: () => void fs.trash(t.path) },
                            ]);
                          }}
                        >
                          <td className="mu-num">
                            {isCur ? player.playing ? <span className="mu-eq"><i /><i /><i /></span> : <Volume1 size={12} /> : null}
                          </td>
                          <td>{t.title}</td>
                          <td style={{ textAlign: 'right' }} className="dim">
                            {durations.has(t.path) ? fmt(durations.get(t.path)!) : ''}
                          </td>
                          <td className="dim">{t.artist}</td>
                          <td className="dim">{new Date(t.added).toLocaleDateString()}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {songs.length === 0 && <div className="empty-state">{query ? 'No Results' : 'Select an artist'}</div>}
              </div>
            </div>
          )}
        </div>
        {dropping && <div className="mu-drop">Drop to add to your library</div>}
      </section>
      <input
        ref={fileInput}
        type="file"
        accept="audio/*"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void importFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
