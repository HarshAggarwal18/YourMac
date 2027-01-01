import { ChevronLeft, ChevronRight, PanelLeft, Plus, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppMenus } from '../../system/menus';
import { useNow } from '../../shell/useScreen';
import { docOf } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { CALENDARS, eventsOn, useCalendar, ymd, type CalEvent } from './store';
import './calendar.css';

type View = 'day' | 'week' | 'month' | 'year';
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOUR_H = 44;

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfWeek = (d: Date) => addDays(d, -d.getDay());
const minutes = (t?: string) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0);
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fmtTime = (t?: string) => {
  if (!t) return '';
  const d = new Date();
  d.setHours(Number(t.slice(0, 2)), Number(t.slice(3, 5)));
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

function monthCells(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export default function Calendar({ windowId }: AppProps) {
  const win = useWindow();
  const { events, add, update, remove } = useCalendar();
  const now = new Date(useNow(60_000));
  const today = ymd(now);
  const [view, setView] = useState<View>('month');
  const [cursor, setCursor] = useState(() => new Date());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [sidebar, setSidebar] = useState(true);
  const [editing, setEditing] = useState<{ id: string; x: number; y: number } | null>(null);
  const [selectedDay, setSelectedDay] = useState(today);
  const bodyRef = useRef<HTMLDivElement>(null);

  const visibleEvents = useMemo(() => events.filter((e) => !hidden.has(e.calendar)), [events, hidden]);

  const title =
    view === 'year'
      ? String(cursor.getFullYear())
      : view === 'day'
        ? cursor.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
        : cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  useEffect(() => {
    win.setTitle('Calendar');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const step = (dir: -1 | 1) => {
    const c = cursor;
    if (view === 'day') setCursor(addDays(c, dir));
    else if (view === 'week') setCursor(addDays(c, 7 * dir));
    else if (view === 'month') setCursor(new Date(c.getFullYear(), c.getMonth() + dir, 1));
    else setCursor(new Date(c.getFullYear() + dir, 0, 1));
  };
  const goToday = () => {
    setCursor(new Date());
    setSelectedDay(today);
  };

  const newEvent = (date: string, start?: string, pos?: { x: number; y: number }) => {
    const s = start ?? (view === 'month' || view === 'year' ? undefined : '09:00');
    const id = add({ title: 'New Event', date, start: s, end: s ? hhmm(minutes(s) + 60) : undefined, calendar: 'home' });
    const box = bodyRef.current?.getBoundingClientRect();
    setEditing({ id, x: pos && box ? pos.x - box.left : 200, y: pos && box ? pos.y - box.top : 80 });
  };

  // Scroll the time grid to the morning.
  useEffect(() => {
    if ((view === 'week' || view === 'day') && bodyRef.current) {
      const grid = bodyRef.current.querySelector('.cal-time-scroll');
      if (grid) grid.scrollTop = HOUR_H * 7.5;
    }
  }, [view]);

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New Event', shortcut: '⌘N', action: () => newEvent(selectedDay) },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Day', shortcut: '⌘1', checked: view === 'day', action: () => setView('day') },
          { label: 'Week', shortcut: '⌘2', checked: view === 'week', action: () => setView('week') },
          { label: 'Month', shortcut: '⌘3', checked: view === 'month', action: () => setView('month') },
          { label: 'Year', shortcut: '⌘4', checked: view === 'year', action: () => setView('year') },
          { separator: true },
          { label: 'Go to Today', shortcut: '⌘T', action: goToday },
          { label: 'Previous', shortcut: '⌘←', action: () => step(-1) },
          { label: 'Next', shortcut: '⌘→', action: () => step(1) },
          { separator: true },
          { label: sidebar ? 'Hide Calendar List' : 'Show Calendar List', action: () => setSidebar((v) => !v) },
        ],
      },
    ],
    [view, cursor, selectedDay, sidebar],
  );

  const editEvent = editing ? events.find((e) => e.id === editing.id) : null;

  return (
    <div className="app calendar" data-testid="calendar">
      {sidebar && (
        <nav className="app-sidebar cal-sidebar" data-drag>
          <div className="sb-section">On My Computer</div>
          {Object.entries(CALENDARS).map(([id, c]) => (
            <label key={id} className="cal-cal">
              <input
                type="checkbox"
                checked={!hidden.has(id)}
                onChange={() => setHidden((h) => {
                  const n = new Set(h);
                  if (n.has(id)) n.delete(id);
                  else n.add(id);
                  return n;
                })}
                style={{ accentColor: c.color }}
              />
              <span>{c.name}</span>
            </label>
          ))}
          <div className="tb-spacer" />
          <MiniMonth
            cursor={cursor}
            today={today}
            selected={selectedDay}
            events={visibleEvents}
            onPick={(d) => {
              setSelectedDay(ymd(d));
              setCursor(d);
            }}
          />
        </nav>
      )}
      <div className="app-col cal-main">
        <div className={`app-toolbar${sidebar ? '' : ' with-lights'}`} data-drag>
          <button className="tb-btn" onClick={() => setSidebar((v) => !v)} aria-label="Calendars" title="Calendars">
            <PanelLeft size={17} />
          </button>
          <button className="tb-btn" onClick={() => newEvent(selectedDay)} aria-label="New event" title="New Event">
            <Plus size={18} />
          </button>
          <div className="tb-spacer" data-drag />
          <div className="segmented">
            {(['day', 'week', 'month', 'year'] as View[]).map((v) => (
              <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
                {v[0].toUpperCase() + v.slice(1)}
              </button>
            ))}
          </div>
          <div className="tb-spacer" data-drag />
        </div>
        <div className="cal-head" data-drag>
          <h2 data-drag>
            {view === 'year' ? (
              <b>{title}</b>
            ) : (
              <>
                <b>{title.split(' ').slice(0, -1).join(' ')}</b> {title.split(' ').slice(-1)}
              </>
            )}
          </h2>
          <div className="cal-nav">
            <button className="tb-btn" onClick={() => step(-1)} aria-label="Previous">
              <ChevronLeft size={16} />
            </button>
            <button className="btn small" onClick={goToday}>
              Today
            </button>
            <button className="tb-btn" onClick={() => step(1)} aria-label="Next">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="cal-body" ref={bodyRef} onPointerDown={(e) => !(e.target as HTMLElement).closest('.cal-editor') && setEditing(null)}>
          {view === 'month' && (
            <MonthView
              cursor={cursor}
              today={today}
              events={visibleEvents}
              selected={selectedDay}
              onSelect={setSelectedDay}
              onCreate={(d, e) => newEvent(d, undefined, { x: e.clientX, y: e.clientY })}
              onOpen={(ev, e) => {
                const box = bodyRef.current!.getBoundingClientRect();
                setEditing({ id: ev.id, x: e.clientX - box.left, y: e.clientY - box.top });
              }}
            />
          )}
          {(view === 'week' || view === 'day') && (
            <TimeGrid
              days={view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)) : [cursor]}
              today={today}
              now={now}
              events={visibleEvents}
              onCreate={(d, t, e) => newEvent(d, t, { x: e.clientX, y: e.clientY })}
              onOpen={(ev, e) => {
                const box = bodyRef.current!.getBoundingClientRect();
                setEditing({ id: ev.id, x: e.clientX - box.left, y: e.clientY - box.top });
              }}
              onMove={(id, date, start) => {
                const ev = events.find((x) => x.id === id);
                if (!ev) return;
                const dur = ev.start && ev.end ? minutes(ev.end) - minutes(ev.start) : 60;
                update(id, { date, start, end: hhmm(Math.min(24 * 60 - 1, minutes(start) + dur)) });
              }}
            />
          )}
          {view === 'year' && (
            <div className="cal-year">
              {Array.from({ length: 12 }, (_, m) => (
                <MiniMonth
                  key={m}
                  cursor={new Date(cursor.getFullYear(), m, 1)}
                  today={today}
                  selected={selectedDay}
                  events={visibleEvents}
                  big
                  onPick={(d) => {
                    setSelectedDay(ymd(d));
                    setCursor(d);
                    setView('day');
                  }}
                />
              ))}
            </div>
          )}
          {editEvent && editing && (
            <EventEditor
              ev={editEvent}
              x={editing.x}
              y={editing.y}
              onChange={(p) => update(editEvent.id, p)}
              onDelete={() => {
                remove(editEvent.id);
                setEditing(null);
              }}
              onClose={() => setEditing(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function MonthView({
  cursor,
  today,
  events,
  selected,
  onSelect,
  onCreate,
  onOpen,
}: {
  cursor: Date;
  today: string;
  events: CalEvent[];
  selected: string;
  onSelect: (d: string) => void;
  onCreate: (d: string, e: React.MouseEvent) => void;
  onOpen: (ev: CalEvent, e: React.MouseEvent) => void;
}) {
  const cells = monthCells(cursor.getFullYear(), cursor.getMonth());
  return (
    <div className="cal-month">
      {DOW.map((d) => (
        <div key={d} className="cm-dow">
          {d}
        </div>
      ))}
      {cells.map((d) => {
        const key = ymd(d);
        const list = eventsOn(events, key);
        const other = d.getMonth() !== cursor.getMonth();
        return (
          <div
            key={key}
            className={`cm-cell${other ? ' other' : ''}${key === selected ? ' selected' : ''}${d.getDay() === 0 || d.getDay() === 6 ? ' weekend' : ''}`}
            onClick={() => onSelect(key)}
            onDoubleClick={(e) => {
              if (!(e.target as HTMLElement).closest('.cm-event')) onCreate(key, e);
            }}
          >
            <div className="cm-num">
              <span className={key === today ? 'today' : ''}>{d.getDate() === 1 ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : d.getDate()}</span>
            </div>
            {list.slice(0, 3).map((ev) => (
              <div
                key={ev.id}
                className={`cm-event${ev.start ? '' : ' allday'}`}
                style={{ '--c': CALENDARS[ev.calendar]?.color ?? '#0a84ff' } as React.CSSProperties}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(ev, e);
                }}
              >
                {ev.start && <span className="cm-dot" />}
                <span className="cm-title">{ev.title}</span>
                {ev.start && <span className="cm-time">{fmtTime(ev.start)}</span>}
              </div>
            ))}
            {list.length > 3 && <div className="cm-more">{list.length - 3} more</div>}
          </div>
        );
      })}
    </div>
  );
}

function TimeGrid({
  days,
  today,
  now,
  events,
  onCreate,
  onOpen,
  onMove,
}: {
  days: Date[];
  today: string;
  now: Date;
  events: CalEvent[];
  onCreate: (d: string, t: string, e: React.MouseEvent) => void;
  onOpen: (ev: CalEvent, e: React.MouseEvent) => void;
  onMove: (id: string, date: string, start: string) => void;
}) {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dragFrom = useRef<{ id: string; y0: number; start: number } | null>(null);
  return (
    <div className="cal-time">
      <div className="ct-head">
        <div className="ct-gutter" />
        {days.map((d) => (
          <div key={ymd(d)} className={`ct-day-head${ymd(d) === today ? ' today' : ''}`}>
            {DOW[d.getDay()]} <b>{d.getDate()}</b>
          </div>
        ))}
      </div>
      <div className="ct-allday">
        <div className="ct-gutter">all-day</div>
        {days.map((d) => (
          <div key={ymd(d)} className="ct-allday-cell">
            {eventsOn(events, ymd(d))
              .filter((e) => !e.start)
              .map((ev) => (
                <div key={ev.id} className="cm-event allday" style={{ '--c': CALENDARS[ev.calendar]?.color } as React.CSSProperties} onClick={(e) => onOpen(ev, e)}>
                  <span className="cm-title">{ev.title}</span>
                </div>
              ))}
          </div>
        ))}
      </div>
      <div className="cal-time-scroll">
        <div className="ct-grid" style={{ height: HOUR_H * 24 }}>
          <div className="ct-gutter">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="ct-hour-label" style={{ top: h * HOUR_H }}>
                {h === 0 ? '' : new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}
              </div>
            ))}
          </div>
          {days.map((d) => {
            const key = ymd(d);
            const list = eventsOn(events, key).filter((e) => e.start);
            return (
              <div
                key={key}
                className="ct-col"
                data-date={key}
                onDoubleClick={(e) => {
                  if ((e.target as HTMLElement).closest('.ct-event')) return;
                  const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top;
                  const m = Math.floor((y / HOUR_H) * 2) * 30;
                  onCreate(key, hhmm(m), e);
                }}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h} className="ct-line" style={{ top: h * HOUR_H }} />
                ))}
                {key === today && <div className="ct-now" style={{ top: (nowMin / 60) * HOUR_H }} />}
                {list.map((ev) => {
                  const s = minutes(ev.start);
                  const e2 = ev.end ? minutes(ev.end) : s + 60;
                  return (
                    <div
                      key={ev.id}
                      className="ct-event"
                      style={{ top: (s / 60) * HOUR_H, height: Math.max(18, ((e2 - s) / 60) * HOUR_H - 2), '--c': CALENDARS[ev.calendar]?.color } as React.CSSProperties}
                      onPointerDown={(e) => {
                        dragFrom.current = { id: ev.id, y0: e.clientY, start: s };
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const d0 = dragFrom.current;
                        if (!d0) return;
                        const dy = e.clientY - d0.y0;
                        (e.currentTarget as HTMLElement).style.transform = `translateY(${dy}px)`;
                      }}
                      onPointerUp={(e) => {
                        const d0 = dragFrom.current;
                        dragFrom.current = null;
                        const el = e.currentTarget as HTMLElement;
                        el.style.transform = '';
                        if (!d0) return;
                        const dy = e.clientY - d0.y0;
                        if (Math.abs(dy) < 4) {
                          onOpen(ev, e);
                          return;
                        }
                        const col = (docOf(el).elementsFromPoint(e.clientX, e.clientY) as HTMLElement[]).find((n) => n.dataset?.date);
                        const delta = Math.round(((dy / HOUR_H) * 60) / 15) * 15;
                        onMove(ev.id, col?.dataset.date ?? key, hhmm(Math.max(0, Math.min(23 * 60 + 45, d0.start + delta))));
                      }}
                    >
                      <div className="ct-ev-title">{ev.title}</div>
                      <div className="ct-ev-time">{fmtTime(ev.start)}</div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function MiniMonth({
  cursor,
  today,
  selected,
  events,
  onPick,
  big = false,
}: {
  cursor: Date;
  today: string;
  selected: string;
  events: CalEvent[];
  onPick: (d: Date) => void;
  big?: boolean;
}) {
  const cells = monthCells(cursor.getFullYear(), cursor.getMonth());
  const has = new Set(events.map((e) => e.date));
  return (
    <div className={`mini-month${big ? ' big' : ''}`}>
      <div className="mm-title">{cursor.toLocaleDateString(undefined, big ? { month: 'long' } : { month: 'long', year: 'numeric' })}</div>
      <div className="mm-grid">
        {DOW.map((d) => (
          <span key={d} className="mm-dow">
            {d[0]}
          </span>
        ))}
        {cells.map((d) => {
          const key = ymd(d);
          const other = d.getMonth() !== cursor.getMonth();
          return (
            <button key={key} className={`mm-day${other ? ' other' : ''}${key === today ? ' today' : ''}${key === selected && !big ? ' sel' : ''}${has.has(key) ? ' has' : ''}`} onClick={() => onPick(d)} tabIndex={-1}>
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function EventEditor({ ev, x, y, onChange, onDelete, onClose }: { ev: CalEvent; x: number; y: number; onChange: (p: Partial<CalEvent>) => void; onDelete: () => void; onClose: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x + 12, top: y - 20 });
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [ev.id]);
  // Keep the popover inside the calendar body.
  useLayoutEffect(() => {
    const el = box.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const maxL = parent.clientWidth - el.offsetWidth - 8;
    const maxT = parent.clientHeight - el.offsetHeight - 8;
    const left = x + 12 > maxL ? Math.max(8, x - el.offsetWidth - 12) : x + 12;
    setPos({ left: Math.max(8, left), top: Math.max(8, Math.min(y - 20, maxT)) });
  }, [x, y]);
  const allDay = !ev.start;
  return (
    <div
      ref={box}
      className="cal-editor"
      style={pos}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT')) onClose();
      }}
    >
      <input ref={ref} className="ce-title" value={ev.title} onChange={(e) => onChange({ title: e.target.value })} aria-label="Event title" />
      <input className="ce-field" placeholder="Add Location" value={ev.location ?? ''} onChange={(e) => onChange({ location: e.target.value })} aria-label="Location" />
      <div className="ce-row">
        <label>date</label>
        <input type="date" className="field" value={ev.date} onChange={(e) => e.target.value && onChange({ date: e.target.value })} />
      </div>
      <div className="ce-row">
        <label>all-day</label>
        <input type="checkbox" checked={allDay} onChange={(e) => onChange(e.target.checked ? { start: undefined, end: undefined } : { start: '09:00', end: '10:00' })} />
      </div>
      {!allDay && (
        <div className="ce-row">
          <label>time</label>
          <input type="time" className="field" value={ev.start} onChange={(e) => onChange({ start: e.target.value })} />
          <span>–</span>
          <input type="time" className="field" value={ev.end} onChange={(e) => onChange({ end: e.target.value })} />
        </div>
      )}
      <div className="ce-row">
        <label>calendar</label>
        <select className="field" value={ev.calendar} onChange={(e) => onChange({ calendar: e.target.value })}>
          {Object.entries(CALENDARS).map(([id, c]) => (
            <option key={id} value={id}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="ce-swatch" style={{ background: CALENDARS[ev.calendar]?.color }} />
      </div>
      <textarea className="ce-notes" placeholder="Add Notes" value={ev.notes ?? ''} onChange={(e) => onChange({ notes: e.target.value })} aria-label="Notes" />
      <div className="ce-actions">
        <button className="tb-btn" onClick={onDelete} aria-label="Delete event" title="Delete Event">
          <Trash2 size={15} />
        </button>
        <button className="btn primary small" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

