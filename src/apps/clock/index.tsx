import { Pause, Play, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../shell/useScreen';
import { useAppMenus } from '../../system/menus';
import { useSettings } from '../../system/settings';
import { useSurfaceWindow } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { PromptSheet, Sheet } from '../shared/Sheet';
import { startClockWatcher, useClock, type Alarm } from './store';
import './clock.css';

type Tab = 'world' | 'alarms' | 'stopwatch' | 'timers';
const TABS: { id: Tab; name: string }[] = [
  { id: 'world', name: 'World Clock' },
  { id: 'alarms', name: 'Alarms' },
  { id: 'stopwatch', name: 'Stopwatch' },
  { id: 'timers', name: 'Timers' },
];
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const cityName = (tz: string) => tz.split('/').pop()!.replace(/_/g, ' ');

/** Parts of the current time in a time zone. */
function zoned(now: number, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric' });
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return { h: Number(p.hour), m: Number(p.minute), s: Number(p.second), date: `${p.year}-${p.month}-${p.day}` };
}

function offsetLabel(now: number, tz: string): string {
  const here = new Date(now);
  const z = zoned(now, tz);
  const local = { h: here.getHours(), m: here.getMinutes(), date: `${here.getFullYear()}-${here.getMonth() + 1}-${here.getDate()}` };
  let diff = z.h * 60 + z.m - (local.h * 60 + local.m);
  let day = 'Today';
  if (z.date !== local.date) {
    const ahead = z.date > local.date;
    day = ahead ? 'Tomorrow' : 'Yesterday';
    diff += ahead ? 1440 : -1440;
  }
  const hrs = Math.round((diff / 60) * 2) / 2;
  const rel = hrs === 0 ? 'Same time' : `${hrs > 0 ? '+' : ''}${hrs}HRS`;
  return `${day}, ${rel}`;
}

function AnalogClock({ h, m, s, size, dark }: { h: number; m: number; s: number; size: number; dark: boolean }) {
  const r = size / 2;
  const hand = (deg: number, len: number, w: number, color: string) => (
    <line x1={r} y1={r} x2={r + Math.sin((deg * Math.PI) / 180) * len} y2={r - Math.cos((deg * Math.PI) / 180) * len} stroke={color} strokeWidth={w} strokeLinecap="round" />
  );
  const fg = dark ? '#fff' : '#1c1c1e';
  return (
    <svg width={size} height={size} className={`analog${dark ? ' dark' : ''}`}>
      <circle cx={r} cy={r} r={r - 1} className="face" />
      {Array.from({ length: 12 }, (_, i) => {
        const a = (i * 30 * Math.PI) / 180;
        return (
          <text key={i} x={r + Math.sin(a) * r * 0.78} y={r - Math.cos(a) * r * 0.78} dy="0.35em" textAnchor="middle" fontSize={size * 0.11} fill={fg} fontWeight={500}>
            {i === 0 ? 12 : i}
          </text>
        );
      })}
      {hand((h % 12) * 30 + m * 0.5, r * 0.48, size * 0.035, fg)}
      {hand(m * 6 + s * 0.1, r * 0.64, size * 0.025, fg)}
      {hand(s * 6, r * 0.66, size * 0.01, '#ff9f0a')}
      <circle cx={r} cy={r} r={size * 0.025} fill="#ff9f0a" />
    </svg>
  );
}

export default function Clock({ windowId }: AppProps) {
  const win = useWindow();
  const [tab, setTab] = useState<Tab>('world');
  const [adding, setAdding] = useState<null | 'city' | 'alarm' | 'timer'>(null);

  useEffect(() => startClockWatcher(), []);
  useEffect(() => {
    win.setTitle(TABS.find((t) => t.id === tab)!.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New City', disabled: tab !== 'world', action: () => setAdding('city') },
          { label: 'New Alarm', shortcut: '⌘N', disabled: tab !== 'alarms', action: () => setAdding('alarm') },
          { label: 'New Timer', disabled: tab !== 'timers', action: () => setAdding('timer') },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
        ],
      },
      {
        title: 'View',
        items: TABS.map((t, i) => ({ label: t.name, shortcut: `⌘${i + 1}`, checked: tab === t.id, action: () => setTab(t.id) })),
      },
    ],
    [tab],
  );

  return (
    <div className="clock-app" data-testid="clock">
      <header className="app-toolbar with-lights clock-toolbar" data-drag>
        <div className="tb-spacer" />
        <div className="segmented" data-no-drag>
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
        <div className="tb-spacer" />
        {tab !== 'stopwatch' ? (
          <button className="tb-btn" data-no-drag title="Add" onClick={() => setAdding(tab === 'world' ? 'city' : tab === 'alarms' ? 'alarm' : 'timer')}>
            <Plus size={18} />
          </button>
        ) : (
          <span style={{ width: 28 }} />
        )}
      </header>
      <div className="clock-body">
        {tab === 'world' && <WorldClock />}
        {tab === 'alarms' && <Alarms onAdd={() => setAdding('alarm')} />}
        {tab === 'stopwatch' && <Stopwatch />}
        {tab === 'timers' && <Timers onAdd={() => setAdding('timer')} />}
      </div>
      {adding === 'city' && <CityPicker onClose={() => setAdding(null)} />}
      {adding === 'alarm' && <AlarmEditor onClose={() => setAdding(null)} />}
      {adding === 'timer' && <TimerEditor onClose={() => setAdding(null)} />}
    </div>
  );
}

function WorldClock() {
  const now = useNow(1000);
  const { cities, removeCity } = useClock();
  const h24 = useSettings((s) => s.clock24h);
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const all = [localTz, ...cities.filter((c) => c !== localTz)];
  return (
    <div className="wc-grid">
      {all.map((tz) => {
        const z = zoned(now, tz);
        const night = z.h < 6 || z.h >= 18;
        const time = new Date(now).toLocaleTimeString(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: !h24 });
        return (
          <div key={tz} className="wc-city">
            {tz !== localTz && (
              <button className="wc-remove" onClick={() => removeCity(tz)} aria-label={`Remove ${cityName(tz)}`}>
                <X size={11} />
              </button>
            )}
            <AnalogClock h={z.h} m={z.m} s={z.s} size={118} dark={night} />
            <div className="wc-name">{tz === localTz ? `${cityName(tz)} (Local)` : cityName(tz)}</div>
            <div className="wc-off">{tz === localTz ? 'Today' : offsetLabel(now, tz)}</div>
            <div className="wc-time">{time}</div>
          </div>
        );
      })}
    </div>
  );
}

function CityPicker({ onClose }: { onClose: () => void }) {
  const addCity = useClock((s) => s.addCity);
  const [q, setQ] = useState('');
  const zones = useMemo(() => {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
    return list.filter((z) => z.includes('/') && !z.startsWith('Etc/'));
  }, []);
  const matches = zones.filter((z) => z.toLowerCase().replace(/_/g, ' ').includes(q.toLowerCase())).slice(0, 60);
  return (
    <Sheet onCancel={onClose}>
      <div className="sheet-title">Add City</div>
      <input autoFocus className="field sheet-input" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="city-list">
        {matches.map((z) => (
          <button
            key={z}
            onClick={() => {
              addCity(z);
              onClose();
            }}
          >
            <b>{cityName(z)}</b> <span>{z.split('/')[0].replace(/_/g, ' ')}</span>
          </button>
        ))}
        {matches.length === 0 && <div className="empty-state">No matching cities</div>}
      </div>
      <div className="sheet-buttons">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

function fmtAlarm(time: string, h24: boolean) {
  const [h, m] = time.split(':').map(Number);
  if (h24) return { main: time, ampm: '' };
  return { main: `${h % 12 || 12}:${String(m).padStart(2, '0')}`, ampm: h < 12 ? 'AM' : 'PM' };
}

function repeatLabel(days: number[]) {
  if (!days.length) return '';
  if (days.length === 7) return 'every day';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'weekends';
  return days.map((d) => DAY_NAMES[d]).join(' ');
}

function Alarms({ onAdd }: { onAdd: () => void }) {
  const { alarms, updateAlarm, removeAlarm } = useClock();
  const h24 = useSettings((s) => s.clock24h);
  const [editing, setEditing] = useState<Alarm | null>(null);
  if (!alarms.length)
    return (
      <div className="clock-empty">
        <p>No Alarms</p>
        <button className="btn" onClick={onAdd}>
          Add Alarm
        </button>
        <small>Alarms ring while YourMac is open.</small>
      </div>
    );
  return (
    <div className="alarm-list">
      {alarms.map((a) => {
        const t = fmtAlarm(a.time, h24);
        return (
          <div key={a.id} className={`alarm${a.enabled ? '' : ' off'}`} onDoubleClick={() => setEditing(a)}>
            <div>
              <div className="alarm-time">
                {t.main}
                <span>{t.ampm}</span>
              </div>
              <div className="alarm-label">
                {a.label || 'Alarm'}
                {a.repeat.length ? `, ${repeatLabel(a.repeat)}` : ''}
              </div>
            </div>
            <div className="tb-spacer" />
            <button className="tb-btn" title="Delete" onClick={() => removeAlarm(a.id)}>
              <X size={14} />
            </button>
            <button
              role="switch"
              aria-checked={a.enabled}
              aria-label="Enabled"
              className={`switch${a.enabled ? ' on' : ''}`}
              onClick={() => updateAlarm(a.id, { enabled: !a.enabled })}
            />
          </div>
        );
      })}
      {editing && <AlarmEditor alarm={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AlarmEditor({ alarm, onClose }: { alarm?: Alarm; onClose: () => void }) {
  const { addAlarm, updateAlarm } = useClock();
  const [time, setTime] = useState(alarm?.time ?? `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`);
  const [label, setLabel] = useState(alarm?.label ?? '');
  const [repeat, setRepeat] = useState<number[]>(alarm?.repeat ?? []);
  const save = () => {
    if (alarm) updateAlarm(alarm.id, { time, label, repeat, enabled: true });
    else addAlarm({ time, label, repeat, enabled: true });
    onClose();
  };
  return (
    <Sheet onCancel={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="sheet-title">{alarm ? 'Edit Alarm' : 'Add Alarm'}</div>
        <input autoFocus type="time" className="field alarm-input" value={time} onChange={(e) => setTime(e.target.value)} required />
        <div className="sheet-row">
          <label>Repeat</label>
          <div className="day-picker">
            {DAYS.map((d, i) => (
              <button
                type="button"
                key={i}
                className={repeat.includes(i) ? 'on' : ''}
                onClick={() => setRepeat((r) => (r.includes(i) ? r.filter((x) => x !== i) : [...r, i].sort()))}
                aria-label={DAY_NAMES[i]}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
        <div className="sheet-row">
          <label>Label</label>
          <input className="field" value={label} placeholder="Alarm" onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div className="sheet-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}

const fmtWatch = (ms: number) => {
  const cs = Math.floor(ms / 10) % 100;
  const s = Math.floor(ms / 1000) % 60;
  const m = Math.floor(ms / 60000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(cs).padStart(2, '0')}`;
};

function Stopwatch() {
  // Kept in module state so the stopwatch keeps running if the tab changes.
  const [, render] = useState(0);
  const win = useSurfaceWindow();
  const sw = stopwatch;
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      render((n) => n + 1);
      raf = win.requestAnimationFrame(loop);
    };
    if (sw.startedAt !== null) raf = win.requestAnimationFrame(loop);
    return () => win.cancelAnimationFrame(raf);
  }, [sw.startedAt, win]);
  const elapsed = sw.base + (sw.startedAt !== null ? performance.now() - sw.startedAt : 0);
  const running = sw.startedAt !== null;
  const lapStart = sw.laps.reduce((a, b) => a + b, 0);
  const current = elapsed - lapStart;
  const done = sw.laps;
  const min = done.length > 1 ? Math.min(...done) : -1;
  const max = done.length > 1 ? Math.max(...done) : -1;

  const startStop = () => {
    if (running) {
      sw.base = elapsed;
      sw.startedAt = null;
    } else sw.startedAt = performance.now();
    render((n) => n + 1);
  };
  const lapReset = () => {
    if (running) sw.laps = [...sw.laps, current];
    else {
      sw.base = 0;
      sw.laps = [];
    }
    render((n) => n + 1);
  };

  return (
    <div className="stopwatch">
      <div className="sw-display">{fmtWatch(elapsed)}</div>
      <div className="sw-buttons">
        <button className="round gray" onClick={lapReset} disabled={!running && elapsed === 0}>
          {running || elapsed === 0 ? 'Lap' : 'Reset'}
        </button>
        <button className={`round ${running ? 'red' : 'green'}`} onClick={startStop}>
          {running ? 'Stop' : 'Start'}
        </button>
      </div>
      <div className="sw-laps">
        {(running || done.length > 0) && (
          <div className="sw-lap">
            <span>Lap {done.length + 1}</span>
            <span>{fmtWatch(current)}</span>
          </div>
        )}
        {[...done].reverse().map((l, i) => (
          <div key={i} className={`sw-lap${l === min ? ' best' : l === max ? ' worst' : ''}`}>
            <span>Lap {done.length - i}</span>
            <span>{fmtWatch(l)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
const stopwatch: { base: number; startedAt: number | null; laps: number[] } = { base: 0, startedAt: null, laps: [] };

const fmtTimer = (ms: number) => {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

function Timers({ onAdd }: { onAdd: () => void }) {
  const now = useNow(250);
  const { timers, pauseTimer, resumeTimer, removeTimer, addTimer } = useClock();
  if (!timers.length)
    return (
      <div className="clock-empty">
        <p>No Timers</p>
        <div className="presets">
          {[1, 3, 5, 10, 15, 30].map((m) => (
            <button key={m} className="round gray small" onClick={() => addTimer(m * 60000, `${m} min`)}>
              {m}
              <small>min</small>
            </button>
          ))}
        </div>
        <button className="btn" onClick={onAdd}>
          Custom Timer…
        </button>
      </div>
    );
  return (
    <div className="timer-grid">
      {timers.map((t) => {
        const left = t.endsAt ? Math.max(0, t.endsAt - now) : (t.left ?? 0);
        const frac = t.total ? left / t.total : 0;
        const R = 70;
        const C = 2 * Math.PI * R;
        const finished = !t.endsAt && t.left === 0;
        return (
          <div key={t.id} className={`timer${finished ? ' finished' : ''}`}>
            <button className="wc-remove" onClick={() => removeTimer(t.id)} aria-label="Remove timer">
              <X size={11} />
            </button>
            <svg width={160} height={160} className="ring">
              <circle cx={80} cy={80} r={R} className="track" />
              <circle cx={80} cy={80} r={R} className="bar" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
            </svg>
            <div className="timer-center">
              <div className="timer-left">{finished ? 'Done' : fmtTimer(left)}</div>
              <div className="timer-label">{t.label}</div>
            </div>
            <div className="timer-buttons">
              {finished ? (
                <button
                  className="round gray small"
                  onClick={() => {
                    removeTimer(t.id);
                    addTimer(t.total, t.label);
                  }}
                >
                  Repeat
                </button>
              ) : t.endsAt ? (
                <button className="round orange small" onClick={() => pauseTimer(t.id)} aria-label="Pause">
                  <Pause size={14} fill="currentColor" />
                </button>
              ) : (
                <button className="round green small" onClick={() => resumeTimer(t.id)} aria-label="Resume">
                  <Play size={14} fill="currentColor" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TimerEditor({ onClose }: { onClose: () => void }) {
  const addTimer = useClock((s) => s.addTimer);
  const [h, setH] = useState(0);
  const [m, setM] = useState(5);
  const [s, setS] = useState(0);
  const first = useRef<HTMLInputElement>(null);
  const ms = ((h * 60 + m) * 60 + s) * 1000;
  return (
    <PromptSheet
      title="New Timer"
      initial="Timer"
      placeholder="Label"
      okLabel="Start"
      onCancel={onClose}
      onOk={(label) => {
        if (ms > 0) addTimer(ms, label);
        onClose();
      }}
    >
      <div className="timer-fields">
        {(
          [
            ['hours', h, setH, 23],
            ['min', m, setM, 59],
            ['sec', s, setS, 59],
          ] as const
        ).map(([name, v, set, max], i) => (
          <label key={name}>
            <input
              ref={i === 0 ? first : undefined}
              type="number"
              className="field"
              min={0}
              max={max}
              value={v}
              onChange={(e) => set(Math.max(0, Math.min(max, Number(e.target.value) || 0)))}
            />
            <span>{name}</span>
          </label>
        ))}
      </div>
    </PromptSheet>
  );
}
