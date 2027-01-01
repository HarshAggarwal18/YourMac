import { useEffect, useMemo, useState } from 'react';
import { CALENDARS, useCalendar, ymd } from '../../apps/calendar/store';
import { useReminders } from '../../apps/reminders/store';
import { appFor } from '../../apps/registry';
import { AppIcon } from '../../icons/AppIcon';
import { formatSize } from '../../system/fs/types';
import { useBattery } from '../../system/hooks';
import { native } from '../../system/native';
import { isReplaced, useRealApps } from '../../system/realApps';
import { sys, useSystem } from '../../system/store';
import { forEachSurface } from '../../system/surface';
import { relTime } from '../Hosts';
import { usePresence } from '../usePresence';
import { useNow } from '../useScreen';

export function NotificationCenter() {
  const open = useSystem((s) => s.overlay === 'notifications');
  const { mounted, closing } = usePresence(open, 260);
  if (!mounted) return null;
  return <Panel closing={closing} />;
}

// The sample reminders a new browser profile starts with (apps/reminders/store.ts).
// They are demo content, not the person's, so the desktop app never shows them here.
const SAMPLE_REMINDERS = new Set(['r1', 'r2', 'r3']);

function Panel({ closing }: { closing: boolean }) {
  const notices = useSystem((s) => s.notices);
  // In the Windows desktop app a real app may replace the built-in Calendar or
  // Reminders; their widgets then have no data of the person's to show.
  useRealApps((s) => s.loaded);
  useRealApps((s) => s.browser);
  useSystem((s) => s.externalApps);
  const calendarReplaced = isReplaced('calendar');
  const remindersReplaced = isReplaced('reminders');
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.notif-center, [data-testid="clock"]')) sys().setOverlay(null);
    };
    // A click anywhere outside closes it, so listen on every surface (shell
    // mode: the menu bar, Dock and app windows are separate DOM windows).
    return forEachSurface((s) => {
      s.win.addEventListener('pointerdown', close, true);
      return () => s.win.removeEventListener('pointerdown', close, true);
    });
  }, []);
  const groups = useMemo(() => {
    const m = new Map<string, typeof notices>();
    for (const n of notices) m.set(n.appId, [...(m.get(n.appId) ?? []), n]);
    return [...m.entries()];
  }, [notices]);

  return (
    <div className={`notif-center${closing ? ' closing' : ''}`} data-testid="notification-center">
      {groups.length > 0 && (
        <div className="nc-section">
          <div className="nc-head">
            <span>Notifications</span>
            <button onClick={() => sys().clearNotices()}>Clear All</button>
          </div>
          {groups.map(([appId, list]) => (
            <div key={appId} className="nc-group">
              {list.slice(0, 3).map((n, i) => (
                <button
                  key={n.id}
                  className={`nc-card${i > 0 ? ' stacked' : ''}`}
                  onClick={() => {
                    sys().setOverlay(null);
                    if (n.action) n.action();
                    else sys().launch(appId);
                  }}
                >
                  <AppIcon id={appId} size={32} />
                  <div className="nc-card-body">
                    <div className="nc-card-head">
                      <b>{n.title}</b>
                      <span>{relTime(n.time)}</span>
                    </div>
                    {n.body && <div className="nc-card-text">{n.body}</div>}
                  </div>
                </button>
              ))}
              {list.length > 3 && <div className="nc-more">{list.length - 3} more from {appFor(appId)?.name}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="nc-widgets">
        <CalendarWidget showEvents={!calendarReplaced} />
        <div className="nc-row">
          <ClockWidget />
          <BatteryWidget />
        </div>
        {!remindersReplaced && <RemindersWidget />}
      </div>
    </div>
  );
}

/** Today and the month. Events come from the built-in Calendar, so they are left out when a real app replaces it. */
function CalendarWidget({ showEvents }: { showEvents: boolean }) {
  const events = useCalendar((s) => s.events);
  const now = new Date(useNow(60_000));
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: first.getDay() + days }, (_, i) => (i < first.getDay() ? null : i - first.getDay() + 1));
  const upcoming = events
    .filter((e) => e.date >= ymd(now))
    .sort((a, b) => (a.date + (a.start ?? '')).localeCompare(b.date + (b.start ?? '')))
    .slice(0, 3);
  return (
    <button className="widget widget-cal" onClick={() => (sys().setOverlay(null), sys().launch('calendar'))}>
      <div className="wc-left">
        <div className="wc-day">{now.toLocaleDateString(undefined, { weekday: 'long' }).toUpperCase()}</div>
        <div className="wc-num">{now.getDate()}</div>
        {showEvents && (
          <div className="wc-events">
            {upcoming.length === 0 && <div className="muted">No upcoming events</div>}
            {upcoming.map((e) => (
              <div key={e.id} className="wc-event" style={{ borderColor: CALENDARS[e.calendar]?.color }}>
                <b>{e.title}</b>
                <span>{e.date === ymd(now) ? (e.start ?? 'All day') : new Date(e.date + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="wc-month">
        <div className="wc-month-name">{now.toLocaleDateString(undefined, { month: 'long' }).toUpperCase()}</div>
        <div className="wc-grid">
          {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
            <span key={i} className="wc-dow">
              {d}
            </span>
          ))}
          {cells.map((d, i) => (
            <span key={i} className={d === now.getDate() ? 'today' : ''}>
              {d ?? ''}
            </span>
          ))}
        </div>
      </div>
    </button>
  );
}

function ClockWidget() {
  const now = new Date(useNow(1000));
  const h = now.getHours() % 12;
  const m = now.getMinutes();
  const s = now.getSeconds();
  return (
    <button className="widget widget-clock" onClick={() => (sys().setOverlay(null), sys().launch('clock'))}>
      <svg viewBox="0 0 100 100" width="100%" height="100%">
        <circle cx="50" cy="50" r="46" fill="#fff" />
        {Array.from({ length: 12 }, (_, i) => (
          <text key={i} x={50 + 36 * Math.sin((i + 1) * (Math.PI / 6))} y={54 - 36 * Math.cos((i + 1) * (Math.PI / 6))} fontSize="10" textAnchor="middle" fill="#1c1c1e" fontWeight="500">
            {i + 1}
          </text>
        ))}
        <path d="M50 50V27" stroke="#1c1c1e" strokeWidth="3.5" strokeLinecap="round" transform={`rotate(${(h + m / 60) * 30} 50 50)`} />
        <path d="M50 50V16" stroke="#1c1c1e" strokeWidth="2.5" strokeLinecap="round" transform={`rotate(${(m + s / 60) * 6} 50 50)`} />
        <path d="M50 58V14" stroke="#ff9f0a" strokeWidth="1.2" strokeLinecap="round" transform={`rotate(${s * 6} 50 50)`} />
        <circle cx="50" cy="50" r="2.5" fill="#ff9f0a" />
      </svg>
      <div className="widget-caption">{Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').pop()?.replace(/_/g, ' ')}</div>
    </button>
  );
}

function BatteryWidget() {
  const battery = useBattery();
  const level = battery?.present ? battery.level : null;
  if (level === null) return <StorageWidget />;
  return (
    <div className="widget widget-battery">
      <div className="wb-ring" style={{ '--p': `${(level ?? 0) * 100}%` } as React.CSSProperties}>
        <span>{level === null ? '—' : `${Math.round(level * 100)}%`}</span>
      </div>
      <div className="widget-caption">{level === null ? 'No battery' : battery?.charging ? 'Charging' : 'Battery'}</div>
    </div>
  );
}

function StorageWidget() {
  const [est, setEst] = useState<{ usage: number; quota: number } | null>(null);
  useEffect(() => {
    if (native) {
      void native.system.info().then((i) => i.disk && setEst({ usage: i.disk.total - i.disk.free, quota: i.disk.total }));
    } else {
      void navigator.storage?.estimate?.().then((e) => setEst({ usage: e.usage ?? 0, quota: e.quota ?? 0 }));
    }
  }, []);
  const pct = est && est.quota ? est.usage / est.quota : 0;
  return (
    <div className="widget widget-storage">
      <div className="widget-caption" style={{ opacity: 1 }}>
        {native ? 'Disk' : 'Browser Storage'}
      </div>
      <div className="ws-big">{est ? formatSize(est.usage) : '—'}</div>
      <div className="ws-bar">
        <span style={{ width: `${Math.max(2, pct * 100)}%` }} />
      </div>
      <div className="muted small">{est ? `of ${formatSize(est.quota)} used` : 'Unavailable'}</div>
    </div>
  );
}

function RemindersWidget() {
  const all = useReminders((s) => s.items);
  const items = native ? all.filter((i) => !SAMPLE_REMINDERS.has(i.id)) : all;
  const update = useReminders((s) => s.update);
  const open = items.filter((i) => !i.done).slice(0, 4);
  return (
    <div className="widget widget-rem">
      <div className="wr-head">
        <AppIcon id="reminders" size={20} />
        <b>Reminders</b>
        <span className="wr-count">{items.filter((i) => !i.done).length}</span>
      </div>
      {open.length === 0 && <div className="muted">All done</div>}
      {open.map((r) => (
        <label key={r.id} className="wr-item">
          <input type="checkbox" checked={r.done} onChange={() => update(r.id, { done: !r.done })} />
          <span>{r.title}</span>
        </label>
      ))}
    </div>
  );
}
