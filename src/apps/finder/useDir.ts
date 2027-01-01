import { useEffect, useState } from 'react';
import { fs, onFsChange, type FsEntry } from '../../system/fs';

/** Directory listing that refreshes when the filesystem changes. */
export function useDir(path: string | null, query = '') {
  const [state, setState] = useState<{ path: string | null; entries: FsEntry[]; error: string | null; loading: boolean }>({
    path: null,
    entries: [],
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  useEffect(
    () =>
      onFsChange((dirs) => {
        if (query || (path && dirs.has(path))) setTick((t) => t + 1);
      }),
    [path, query],
  );
  useEffect(() => {
    if (!path) return;
    let alive = true;
    const job = query ? fs.search(query, 300) : fs.list(path);
    job
      .then((entries) => alive && setState({ path, entries, error: null, loading: false }))
      .catch((err) => alive && setState({ path, entries: [], error: String(err?.message ?? err), loading: false }));
    return () => {
      alive = false;
    };
  }, [path, query, tick]);
  return state.path === path ? state : { ...state, entries: [], loading: true };
}

