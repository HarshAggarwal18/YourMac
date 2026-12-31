import { create } from 'zustand';
import { fs, paths } from '../../system/fs';
import { useSettings } from '../../system/settings';

export interface Track {
  path: string;
  title: string;
  artist: string;
}

interface PlayerState {
  queue: Track[];
  index: number;
  playing: boolean;
  time: number;
  duration: number;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  setShuffle: (on: boolean) => void;
  cycleRepeat: () => void;
  setQueue: (q: Track[], start: number) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seek: (t: number) => void;
  stop: () => void;
}

let audio: HTMLAudioElement | null = null;
function el(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio();
    const s0 = useSettings.getState();
    audio.volume = s0.muted ? 0 : s0.volume;
    audio.addEventListener('timeupdate', () => usePlayer.setState({ time: audio!.currentTime }));
    audio.addEventListener('loadedmetadata', () => usePlayer.setState({ duration: audio!.duration || 0 }));
    audio.addEventListener('ended', () => {
      const p = usePlayer.getState();
      if (p.repeat === 'one') {
        audio!.currentTime = 0;
        void audio!.play().catch(() => undefined);
      } else if (p.repeat === 'off' && !p.shuffle && p.index >= p.queue.length - 1) {
        usePlayer.setState({ playing: false, time: 0 });
      } else p.next();
    });
    audio.addEventListener('play', () => usePlayer.setState({ playing: true }));
    audio.addEventListener('pause', () => usePlayer.setState({ playing: false }));
    useSettings.subscribe((s) => {
      if (audio) audio.volume = s.muted ? 0 : s.volume;
    });
  }
  return audio;
}

async function load(t: Track | undefined, autoplay: boolean) {
  if (!t) return;
  const a = el();
  a.src = await fs.url(t.path);
  if (autoplay) await a.play().catch(() => undefined);
}

export function trackFromPath(p: string): Track {
  const stem = paths.stem(p);
  const m = /^(.+?)\s+-\s+(.+)$/.exec(stem);
  return m ? { path: p, artist: m[1], title: m[2] } : { path: p, artist: 'Unknown Artist', title: stem };
}

export const usePlayer = create<PlayerState>()((set, get) => ({
  queue: [],
  index: 0,
  playing: false,
  time: 0,
  duration: 0,
  shuffle: false,
  repeat: 'off',
  setShuffle: (shuffle) => set({ shuffle }),
  cycleRepeat: () => set((s) => ({ repeat: s.repeat === 'off' ? 'all' : s.repeat === 'all' ? 'one' : 'off' })),
  setQueue: (queue, start) => {
    set({ queue, index: start, time: 0 });
    void load(queue[start], true);
  },
  toggle: () => {
    const a = el();
    if (!a.src) {
      const { queue, index } = get();
      void load(queue[index], true);
      return;
    }
    if (a.paused) void a.play().catch(() => undefined);
    else a.pause();
  },
  next: () => {
    const { queue, index, shuffle } = get();
    if (!queue.length) return;
    const i = shuffle && queue.length > 1 ? (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length : (index + 1) % queue.length;
    set({ index: i, time: 0 });
    void load(queue[i], true);
  },
  prev: () => {
    const a = el();
    const { queue, index } = get();
    if (!queue.length) return;
    if (a.currentTime > 3) {
      a.currentTime = 0;
      return;
    }
    const i = (index - 1 + queue.length) % queue.length;
    set({ index: i, time: 0 });
    void load(queue[i], true);
  },
  seek: (t) => {
    el().currentTime = t;
  },
  stop: () => {
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
    }
    set({ playing: false, time: 0 });
  },
}));
