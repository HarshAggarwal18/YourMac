import { Info, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { appFor } from '../registry';
import { AppIcon } from '../../icons/AppIcon';
import { useAppMenus } from '../../system/menus';
import { native, type Metrics } from '../../system/native';
import { runningApps, sys, useSystem } from '../../system/store';
import { useSurfaceWindow } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './activity.css';

type Tab = 'cpu' | 'memory' | 'disk';

interface Row {
  key: string;
  name: string;
  pid?: number;
  appId?: string;
  cpu?: number;
  memory?: number;
  threads?: number;
  windows?: number;
}

const HISTORY = 60;

const bytes = (n?: number) => {
  if (n === undefined || !Number.isFinite(n)) return '—';
  const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
};

/** Browser-only measurements. Every number here is labelled for what it is. */
interface BrowserStats {
  heapUsed?: number;
  heapTotal?: number;
  heapLimit?: number;
  /** Share of the last second spent in tasks longer than 50 ms. */
  busy: number;
  fps: number;
  storageUsed?: number;
  storageQuota?: number;
  cores: number;
  deviceMemoryGb?: number;
}

function useBrowserStats(enabled: boolean): BrowserStats {
  const [stats, setStats] = useState<BrowserStats>({ busy: 0, fps: 0, cores: navigator.hardwareConcurrency || 0 });
  const win = useSurfaceWindow();
  useEffect(() => {
    if (!enabled) return;
    let longMs = 0;
    let frames = 0;
    let raf = 0;
    let obs: PerformanceObserver | null = null;
    try {
      obs = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) longMs += e.duration;
      });
      obs.observe({ type: 'longtask', buffered: false });
    } catch {
      obs = null;
    }
    const frame = () => {
      frames++;
      raf = win.requestAnimationFrame(frame);
    };
    raf = win.requestAnimationFrame(frame);
    const sample = async () => {
      const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
      const est = await navigator.storage?.estimate?.().catch(() => undefined);
      setStats({
        heapUsed: mem?.usedJSHeapSize,
        heapTotal: mem?.totalJSHeapSize,
        heapLimit: mem?.jsHeapSizeLimit,
        busy: Math.min(100, (longMs / 1000) * 100),
        fps: frames,
        storageUsed: est?.usage,
        storageQuota: est?.quota,
        cores: navigator.hardwareConcurrency || 0,
        deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
      });
      longMs = 0;
      frames = 0;
    };
    void sample();
    const t = window.setInterval(() => void sample(), 1000);
    return () => {
      window.clearInterval(t);
      win.cancelAnimationFrame(raf);
      obs?.disconnect();
    };
  }, [enabled, win]);
  return stats;
}

function Graph({ values, color, max = 100 }: { values: number[]; color: string; max?: number }) {
  const w = 220;
  const h = 64;
  const pts = values.map((v, i) => `${(i / (HISTORY - 1)) * w},${h - (Math.min(v, max) / max) * h}`);
  const pad = HISTORY - values.length;
  const shifted = pts.map((p) => {
    const [x, y] = p.split(',').map(Number);
    return `${x + (pad / (HISTORY - 1)) * w},${y}`;
  });
  return (
    <svg className="am-graph" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={0} x2={w} y1={h * f} y2={h * f} className="grid" />
      ))}
      {shifted.length > 1 && (
        <>
          <polygon points={`${shifted[0].split(',')[0]},${h} ${shifted.join(' ')} ${w},${h}`} fill={color} fillOpacity={0.25} />
          <polyline points={shifted.join(' ')} fill="none" stroke={color} strokeWidth={1.2} />
        </>
      )}
    </svg>
  );
}

export default function ActivityMonitor({ windowId }: AppProps) {
  const win = useWindow();
  const [tab, setTab] = useState<Tab>('cpu');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: keyof Row; dir: 1 | -1 }>({ key: 'cpu', dir: -1 });
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [nativeError, setNativeError] = useState<string | null>(null);
  const cpuHistory = useRef<number[]>([]);
  const memHistory = useRef<number[]>([]);
  const browser = useBrowserStats(!native);
  const windows = useSystem((s) => s.windows);
  const order = useSystem((s) => s.order);

  // Native metrics every two seconds.
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const poll = async () => {
      try {
        const m = await native!.system.metrics();
        if (!alive) return;
        setMetrics(m);
        setNativeError(null);
        cpuHistory.current = [...cpuHistory.current, m.cpu].slice(-HISTORY);
        memHistory.current = [...memHistory.current, (m.memUsed / m.memTotal) * 100].slice(-HISTORY);
      } catch (err) {
        if (alive) setNativeError(String((err as Error)?.message ?? err));
      }
    };
    void poll();
    const t = window.setInterval(() => void poll(), 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  // Browser history.
  useEffect(() => {
    if (native) return;
    cpuHistory.current = [...cpuHistory.current, browser.busy].slice(-HISTORY);
    if (browser.heapUsed && browser.heapLimit) memHistory.current = [...memHistory.current, (browser.heapUsed / browser.heapLimit) * 100].slice(-HISTORY);
  }, [browser]);

  const rows: Row[] = useMemo(() => {
    if (native) {
      return (metrics?.processes ?? []).map((p) => ({ key: `p${p.pid}`, name: p.name, pid: p.pid, cpu: p.cpu, memory: p.memory, threads: p.threads }));
    }
    const apps = runningApps({ order, windows });
    return apps.map((id) => ({
      key: id,
      appId: id,
      name: appFor(id)?.name ?? id,
      windows: Object.values(windows).filter((w) => w.appId === id && w.phase !== 'closing').length,
    }));
  }, [metrics, windows, order]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.pid ?? '').includes(q));
    const k = sort.key;
    return list.sort((a, b) => {
      const x = a[k];
      const y = b[k];
      const v = typeof x === 'string' || typeof y === 'string' ? String(x ?? '').localeCompare(String(y ?? '')) : Number(x ?? -1) - Number(y ?? -1);
      return v * sort.dir;
    });
  }, [rows, query, sort]);

  const sel = rows.find((r) => r.key === selected);

  const quit = (force: boolean) => {
    if (!sel) return;
    if (sel.appId) {
      if (sel.appId === 'finder') return;
      sys().quitApp(sel.appId);
      return;
    }
    if (sel.pid === undefined || !native) return;
    sys().showAlert({
      appId: 'activity',
      title: `Are you sure you want to ${force ? 'force quit' : 'quit'} this process?`,
      message: `“${sel.name}” (PID ${sel.pid}) will be ended. Unsaved changes in it will be lost.`,
      buttons: [
        { label: 'Cancel' },
        {
          label: force ? 'Force Quit' : 'Quit',
          primary: true,
          destructive: force,
          action: () =>
            void native!.system.endProcess(sel.pid!).then((ok) => {
              if (!ok) sys().notify({ appId: 'activity', title: 'The process couldn’t be ended', body: `${sel.name} (PID ${sel.pid})` });
            }),
        },
      ],
    });
  };

  useEffect(() => {
    win.setTitle('Activity Monitor');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'View',
        items: [
          { label: 'CPU', shortcut: '⌘1', checked: tab === 'cpu', action: () => setTab('cpu') },
          { label: 'Memory', shortcut: '⌘2', checked: tab === 'memory', action: () => setTab('memory') },
          { label: 'Disk', shortcut: '⌘3', checked: tab === 'disk', action: () => setTab('disk') },
          { separator: true },
          { label: 'Quit Process', shortcut: '⌥⌘Q', disabled: !sel || sel.appId === 'finder', action: () => quit(false) },
        ],
      },
    ],
    [tab, sel],
  );

  const sortBy = (key: keyof Row) => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : key === 'name' ? 1 : -1 }));
  const th = (key: keyof Row, label: string, align: 'left' | 'right' = 'right', width?: number) => (
    <th onClick={() => sortBy(key)} style={{ textAlign: align, width }} className={sort.key === key ? 'sorted' : ''}>
      {label}
      {sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
    </th>
  );

  const disk = metrics ? undefined : browser;
  const [nativeInfo, setNativeInfo] = useState<{ total: number; free: number } | null>(null);
  useEffect(() => {
    if (native && tab === 'disk') void native.system.info().then((i) => setNativeInfo(i.disk ?? null), () => setNativeInfo(null));
  }, [tab]);

  return (
    <div className="app am" data-testid="activity">
      <section className="app-col" style={{ flex: 1 }}>
        <header className="app-toolbar with-lights" data-drag>
          <div className="am-title">
            <div className="tb-title">Activity Monitor</div>
            <div className="tb-subtitle">{native ? 'All Processes' : 'YourMac Apps'}</div>
          </div>
          <div className="tb-group" data-no-drag>
            <button className="tb-btn" title="Quit process" disabled={!sel || sel.appId === 'finder'} onClick={() => quit(false)}>
              <X size={16} strokeWidth={2.4} />
            </button>
            <button
              className="tb-btn"
              title="Inspect"
              disabled={!sel}
              onClick={() =>
                sel &&
                sys().showAlert({
                  appId: 'activity',
                  title: sel.name,
                  message: sel.pid !== undefined ? `PID ${sel.pid}\nCPU ${sel.cpu?.toFixed(1)}%\nMemory ${bytes(sel.memory)}` : `${sel.windows} window${sel.windows === 1 ? '' : 's'} open`,
                  buttons: [{ label: 'OK', primary: true }],
                })
              }
            >
              <Info size={16} />
            </button>
          </div>
          <div className="tb-spacer" />
          <div className="segmented" data-no-drag>
            {(['cpu', 'memory', 'disk'] as Tab[]).map((t) => (
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                {t === 'cpu' ? 'CPU' : t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <div className="tb-spacer" />
          <label className="tb-search" data-no-drag>
            <Search size={13} />
            <input placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </header>

        <div className="am-table-wrap">
          <table className="table am-table">
            <thead>
              <tr>
                {th('name', 'Process Name', 'left')}
                {native ? (
                  <>
                    {tab === 'cpu' && th('cpu', '% CPU', 'right', 80)}
                    {th('memory', 'Memory', 'right', 100)}
                    {tab === 'cpu' && th('threads', 'Threads', 'right', 70)}
                    {th('pid', 'PID', 'right', 70)}
                  </>
                ) : (
                  <>
                    {th('windows', 'Windows', 'right', 90)}
                    <th style={{ width: 140, textAlign: 'right' }}>Kind</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr
                  key={r.key}
                  className={selected === r.key ? 'selected' : ''}
                  onClick={() => setSelected(r.key)}
                  onDoubleClick={() => r.appId && sys().activate(r.appId)}
                >
                  <td>
                    <span className="am-name">
                      {r.appId ? <AppIcon id={r.appId} size={16} /> : <span className="am-dot" />}
                      {r.name}
                    </span>
                  </td>
                  {native ? (
                    <>
                      {tab === 'cpu' && <td className="num">{r.cpu?.toFixed(1)}</td>}
                      <td className="num">{bytes(r.memory)}</td>
                      {tab === 'cpu' && <td className="num">{r.threads ?? '—'}</td>}
                      <td className="num">{r.pid}</td>
                    </>
                  ) : (
                    <>
                      <td className="num">{r.windows}</td>
                      <td className="num dim">YourMac app</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {native && !metrics && !nativeError && <div className="empty-state">Reading processes…</div>}
          {nativeError && <div className="empty-state">Process information isn’t available: {nativeError}</div>}
        </div>

        <footer className="am-footer">
          {tab === 'cpu' &&
            (native ? (
              <>
                <div className="am-stats">
                  <Stat label="System" value={metrics ? `${metrics.cpu.toFixed(1)}%` : '—'} color="#ff453a" />
                  <Stat label="Processes" value={metrics ? String(metrics.processes.length) : '—'} />
                </div>
                <div className="am-graph-box">
                  <div className="am-graph-title">CPU LOAD</div>
                  <Graph values={cpuHistory.current} color="#ff453a" />
                </div>
              </>
            ) : (
              <>
                <div className="am-stats">
                  <Stat label="Main thread busy" value={`${browser.busy.toFixed(0)}%`} color="#ff453a" />
                  <Stat label="Frame rate" value={`${browser.fps} fps`} />
                  <Stat label="Logical cores" value={browser.cores ? String(browser.cores) : '—'} />
                </div>
                <div className="am-graph-box">
                  <div className="am-graph-title">MAIN THREAD (LONG TASKS)</div>
                  <Graph values={cpuHistory.current} color="#ff453a" />
                </div>
                <p className="am-note">In a browser, YourMac can only measure itself. Run the desktop build to see every Windows process.</p>
              </>
            ))}
          {tab === 'memory' &&
            (native ? (
              <>
                <div className="am-stats">
                  <Stat label="Physical Memory" value={bytes(metrics?.memTotal)} />
                  <Stat label="Memory Used" value={bytes(metrics?.memUsed)} color="#30d158" />
                  <Stat label="Available" value={metrics ? bytes(metrics.memTotal - metrics.memUsed) : '—'} />
                </div>
                <div className="am-graph-box">
                  <div className="am-graph-title">MEMORY USED</div>
                  <Graph values={memHistory.current} color="#30d158" />
                </div>
              </>
            ) : (
              <>
                <div className="am-stats">
                  <Stat label="JS heap used" value={bytes(browser.heapUsed)} color="#30d158" />
                  <Stat label="JS heap limit" value={bytes(browser.heapLimit)} />
                  <Stat label="Device memory" value={browser.deviceMemoryGb ? `≈ ${browser.deviceMemoryGb} GB` : '—'} />
                </div>
                <div className="am-graph-box">
                  <div className="am-graph-title">JS HEAP (THIS TAB)</div>
                  {browser.heapUsed ? <Graph values={memHistory.current} color="#30d158" /> : <div className="am-na">Not reported by this browser</div>}
                </div>
                <p className="am-note">Browsers report only this page’s JavaScript memory, and only some browsers report it at all.</p>
              </>
            ))}
          {tab === 'disk' && (
            <>
              <div className="am-stats">
                {native ? (
                  <>
                    <Stat label="System drive" value={bytes(nativeInfo?.total)} />
                    <Stat label="Free" value={bytes(nativeInfo?.free)} color="#0a84ff" />
                    <Stat label="Used" value={nativeInfo ? bytes(nativeInfo.total - nativeInfo.free) : '—'} />
                  </>
                ) : (
                  <>
                    <Stat label="YourMac storage used" value={bytes(disk?.storageUsed)} color="#0a84ff" />
                    <Stat label="Quota for this site" value={bytes(disk?.storageQuota)} />
                  </>
                )}
              </div>
              <div className="am-graph-box">
                <div className="am-graph-title">{native ? 'SYSTEM DRIVE' : 'SITE STORAGE'}</div>
                <Usage
                  used={native ? (nativeInfo ? nativeInfo.total - nativeInfo.free : undefined) : disk?.storageUsed}
                  total={native ? nativeInfo?.total : disk?.storageQuota}
                />
              </div>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="am-stat">
      <span>
        {color && <i style={{ background: color }} />}
        {label}:
      </span>
      <b>{value}</b>
    </div>
  );
}

function Usage({ used, total }: { used?: number; total?: number }) {
  if (!used || !total) return <div className="am-na">Not reported</div>;
  const pct = (used / total) * 100;
  return (
    <div className="am-usage">
      <div className="am-usage-bar">
        <span style={{ width: `${Math.max(0.5, pct)}%` }} />
      </div>
      <small>{pct < 0.1 ? '< 0.1' : pct.toFixed(1)}% used</small>
    </div>
  );
}
