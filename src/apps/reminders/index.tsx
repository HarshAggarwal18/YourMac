import { Calendar, CalendarClock, Check, CheckCircle2, Flag, Inbox, List, ListPlus, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAppMenus } from '../../system/menus';
import { sys } from '../../system/store';
import { eventPoint, useSurfaceDocument } from '../../system/surface';
import type { AppProps, MenuDef, MenuItem } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { PromptSheet } from '../shared/Sheet';
import { useReminders, type Reminder, type ReminderList } from './store';
import './reminders.css';

type Smart = 'today' | 'scheduled' | 'all' | 'flagged' | 'completed';
type Selection = { smart: Smart } | { list: string };

const SMART: Record<Smart, { name: string; color: string; icon: ReactNode }> = {
  today: { name: 'Today', color: '#0a84ff', icon: <Calendar size={15} /> },
  scheduled: { name: 'Scheduled', color: '#ff453a', icon: <CalendarClock size={15} /> },
  all: { name: 'All', color: '#636366', icon: <Inbox size={15} /> },
  flagged: { name: 'Flagged', color: '#ff9f0a', icon: <Flag size={15} /> },
  completed: { name: 'Completed', color: '#8e8e93', icon: <Check size={15} /> },
};

export const LIST_COLORS = ['#ff453a', '#ff9f0a', '#ffd60a', '#30d158', '#64d2ff', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#a2845e', '#8e8e93'];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOffset = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const parse = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

function dueLabel(due: string): string {
  const t = ymd(new Date());
  if (due === t) return 'Today';
  if (due === dayOffset(1)) return 'Tomorrow';
  if (due === dayOffset(-1)) return 'Yesterday';
  const d = parse(due);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { weekday: sameYear ? 'short' : undefined, day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
}

function matches(sel: Selection, r: Reminder): boolean {
  if ('list' in sel) return r.listId === sel.list;
  const today = ymd(new Date());
  switch (sel.smart) {
    case 'today':
      return !!r.due && r.due <= today;
    case 'scheduled':
      return !!r.due;
    case 'flagged':
      return r.flagged;
    case 'completed':
      return r.done;
    default:
      return true;
  }
}

export default function Reminders({ windowId }: AppProps) {
  const win = useWindow();
  const doc = useSurfaceDocument();
  const { lists, items, add, update, remove, addList, removeList, renameList } = useReminders();
  const [sel, setSel] = useState<Selection>({ list: lists[0]?.id ?? 'reminders' });
  const [query, setQuery] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** Items checked off a moment ago stay visible briefly, like on a Mac. */
  const [lingering, setLingering] = useState<Set<string>>(new Set());
  const [prompt, setPrompt] = useState<null | { mode: 'new' } | { mode: 'rename'; id: string }>(null);
  const [color, setColor] = useState(LIST_COLORS[5]);

  const list = 'list' in sel ? lists.find((l) => l.id === sel.list) : undefined;
  // A deleted list falls back to the first list.
  useEffect(() => {
    if ('list' in sel && !list && lists[0]) setSel({ list: lists[0].id });
  }, [sel, list, lists]);

  const q = query.trim().toLowerCase();
  const searching = !!q;
  const isCompleted = 'smart' in sel && sel.smart === 'completed';

  const visible = useMemo(() => {
    const base = searching
      ? items.filter((r) => r.title.toLowerCase().includes(q) || r.notes?.toLowerCase().includes(q))
      : items.filter((r) => matches(sel, r));
    return base
      .filter((r) => isCompleted || searching || showDone || !r.done || lingering.has(r.id))
      .sort((a, b) => Number(a.done && !lingering.has(a.id)) - Number(b.done && !lingering.has(b.id)) || (a.due ?? '9').localeCompare(b.due ?? '9') || a.created - b.created);
  }, [items, sel, q, searching, showDone, lingering, isCompleted]);

  const countFor = (s: Selection) => items.filter((r) => matches(s, r) && (('smart' in s && s.smart === 'completed') || !r.done)).length;
  const doneHere = items.filter((r) => r.done && matches(sel, r)).length;

  const heading = searching ? `Results for “${query.trim()}”` : list ? list.name : SMART[(sel as { smart: Smart }).smart].name;
  const headColor = searching ? 'var(--text)' : list ? list.color : SMART[(sel as { smart: Smart }).smart].color;

  useEffect(() => {
    win.setTitle(searching ? 'Search' : heading);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heading, searching]);

  const newReminder = () => {
    const listId = list?.id ?? lists[0]?.id;
    if (!listId) return;
    const id = add(listId, '');
    const patch: Partial<Reminder> = {};
    if ('smart' in sel && sel.smart === 'today') patch.due = ymd(new Date());
    if ('smart' in sel && sel.smart === 'scheduled') patch.due = dayOffset(1);
    if ('smart' in sel && sel.smart === 'flagged') patch.flagged = true;
    if (Object.keys(patch).length) update(id, patch);
    setQuery('');
    setSelected(id);
    setEditing(id);
  };

  const toggleDone = (r: Reminder) => {
    const done = !r.done;
    update(r.id, { done });
    if (done && !showDone && !isCompleted) {
      setLingering((s) => new Set(s).add(r.id));
      window.setTimeout(() => setLingering((s) => {
        const n = new Set(s);
        n.delete(r.id);
        return n;
      }), 1400);
    }
  };

  const finishEdit = (r: Reminder, title: string) => {
    setEditing(null);
    if (!title.trim()) remove(r.id);
    else if (title !== r.title) update(r.id, { title: title.trim() });
  };

  const itemMenu = (r: Reminder): MenuItem[] => [
    {
      label: 'Due Date',
      submenu: [
        { label: 'Today', action: () => update(r.id, { due: ymd(new Date()) }) },
        { label: 'Tomorrow', action: () => update(r.id, { due: dayOffset(1) }) },
        { label: 'Next Week', action: () => update(r.id, { due: dayOffset(7) }) },
        { separator: true },
        { label: 'None', disabled: !r.due, action: () => update(r.id, { due: undefined }) },
      ],
    },
    { label: r.flagged ? 'Unflag' : 'Flag', shortcut: '⇧⌘F', action: () => update(r.id, { flagged: !r.flagged }) },
    { label: r.done ? 'Mark as Not Completed' : 'Mark as Completed', action: () => toggleDone(r) },
    {
      label: 'Move to',
      submenu: lists.map((l) => ({ label: l.name, checked: l.id === r.listId, action: () => update(r.id, { listId: l.id }) })),
    },
    { separator: true },
    { label: 'Delete', action: () => remove(r.id) },
  ];

  const listMenu = (l: ReminderList): MenuItem[] => [
    { label: 'Rename', action: () => setPrompt({ mode: 'rename', id: l.id }) },
    {
      label: 'Color',
      submenu: LIST_COLORS.map((c) => ({
        label: ' ',
        icon: <span className="rm-swatch" style={{ background: c }} />,
        checked: l.color === c,
        action: () => useReminders.setState((s) => ({ lists: s.lists.map((x) => (x.id === l.id ? { ...x, color: c } : x)) })),
      })),
    },
    { separator: true },
    {
      label: 'Delete List…',
      disabled: lists.length <= 1,
      action: () =>
        sys().showAlert({
          appId: 'reminders',
          title: `Delete “${l.name}”?`,
          message: 'This will delete all reminders in this list.',
          buttons: [
            { label: 'Cancel' },
            { label: 'Delete', destructive: true, primary: true, action: () => removeList(l.id) },
          ],
        }),
    },
  ];

  const current = selected ? items.find((r) => r.id === selected) : undefined;

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New Reminder', shortcut: '⌘N', action: newReminder },
          { label: 'New List', shortcut: '⇧⌘N', action: () => setPrompt({ mode: 'new' }) },
          { separator: true },
          { label: 'Close', shortcut: '⌘W', action: () => win.close() },
        ],
      },
      {
        title: 'View',
        items: [
          { label: showDone ? 'Hide Completed' : 'Show Completed', shortcut: '⇧⌘H', action: () => setShowDone((v) => !v) },
          { separator: true },
          ...(Object.keys(SMART) as Smart[]).map((s, i) => ({ label: SMART[s].name, shortcut: `⌘${i + 1}`, action: () => setSel({ smart: s }) })),
        ],
      },
      {
        title: 'Edit',
        items: [
          { label: 'Find', shortcut: '⌘F', action: () => doc.querySelector<HTMLInputElement>(`[data-window="${windowId}"] .rm-search input`)?.focus() },
          { label: current?.flagged ? 'Unflag' : 'Flag', shortcut: '⇧⌘F', disabled: !current, action: () => current && update(current.id, { flagged: !current.flagged }) },
          { label: 'Mark as Completed', shortcut: '⇧⌘C', disabled: !current, action: () => current && toggleDone(current) },
        ],
      },
    ],
    [sel, showDone, current, lists, items],
  );

  // Group the Scheduled list by date and the All list by list.
  const groups = useMemo(() => {
    if (searching || !('smart' in sel) || (sel.smart !== 'scheduled' && sel.smart !== 'all')) return null;
    const out = new Map<string, { title: string; color?: string; items: Reminder[] }>();
    if (sel.smart === 'all') {
      for (const l of lists) out.set(l.id, { title: l.name, color: l.color, items: [] });
      for (const r of visible) out.get(r.listId)?.items.push(r);
    } else {
      const today = ymd(new Date());
      for (const r of visible) {
        const key = r.due! < today ? 'overdue' : r.due!;
        if (!out.has(key)) out.set(key, { title: key === 'overdue' ? 'Overdue' : dueLabel(key), color: key === 'overdue' ? '#ff453a' : undefined, items: [] });
        out.get(key)!.items.push(r);
      }
    }
    return [...out.entries()];
  }, [sel, visible, lists, searching]);

  const row = (r: Reminder) => {
    const l = lists.find((x) => x.id === r.listId);
    return (
      <ReminderRow
        key={r.id}
        r={r}
        color={l?.color ?? '#0a84ff'}
        listName={!list ? l?.name : undefined}
        selected={selected === r.id}
        editing={editing === r.id}
        onSelect={() => setSelected(r.id)}
        onEdit={() => setEditing(r.id)}
        onFinish={(t) => finishEdit(r, t)}
        onToggle={() => toggleDone(r)}
        onPatch={(p) => update(r.id, p)}
        onNext={newReminder}
        onMenu={(x, y) => {
          setSelected(r.id);
          sys().openContextMenu(x, y, itemMenu(r));
        }}
      />
    );
  };

  return (
    <div
      className="app reminders"
      data-testid="reminders"
      onKeyDown={(e) => {
        if (editing || (e.target as HTMLElement).closest('input, textarea')) return;
        if ((e.key === 'Delete' || e.key === 'Backspace') && current) {
          remove(current.id);
          setSelected(null);
        } else if (e.key === 'Enter' && current) {
          e.preventDefault();
          setEditing(current.id);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const i = visible.findIndex((r) => r.id === selected);
          const next = visible[Math.max(0, Math.min(visible.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
          if (next) setSelected(next.id);
        }
      }}
      tabIndex={-1}
    >
      <nav className="app-sidebar rm-sidebar" data-drag>
        <label className="rm-search" data-no-drag>
          <Search size={13} />
          <input placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
        </label>
        <div className="rm-tiles">
          {(Object.keys(SMART) as Smart[]).map((s) => (
            <button
              key={s}
              className={`rm-tile${!searching && 'smart' in sel && sel.smart === s ? ' selected' : ''}${s === 'completed' ? ' wide' : ''}`}
              onClick={() => {
                setQuery('');
                setSel({ smart: s });
              }}
            >
              <span className="rm-tile-icon" style={{ background: SMART[s].color }}>
                {SMART[s].icon}
              </span>
              <span className="rm-tile-count">{s === 'completed' ? '' : countFor({ smart: s })}</span>
              <span className="rm-tile-name">{SMART[s].name}</span>
            </button>
          ))}
        </div>
        <div className="sb-section">My Lists</div>
        {lists.map((l) => (
          <div
            key={l.id}
            className={`sb-item rm-list${!searching && list?.id === l.id ? ' selected' : ''}`}
            onClick={() => {
              setQuery('');
              setSel({ list: l.id });
            }}
            onDoubleClick={() => setPrompt({ mode: 'rename', id: l.id })}
            onContextMenu={(e) => {
              e.preventDefault();
              const p = eventPoint(e.nativeEvent);
              sys().openContextMenu(p.x, p.y, listMenu(l));
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-yourmac-reminder')) {
                e.preventDefault();
                e.currentTarget.classList.add('drop');
              }
            }}
            onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
            onDrop={(e) => {
              e.currentTarget.classList.remove('drop');
              const id = e.dataTransfer.getData('application/x-yourmac-reminder');
              if (id) update(id, { listId: l.id });
            }}
          >
            <span className="rm-list-icon" style={{ background: l.color }}>
              <List size={12} strokeWidth={2.6} />
            </span>
            <span className="rm-list-name">{l.name}</span>
            <span className="sb-badge">{countFor({ list: l.id })}</span>
          </div>
        ))}
        <div className="tb-spacer" />
        <button className="rm-add-list" onClick={() => setPrompt({ mode: 'new' })} data-no-drag>
          <ListPlus size={15} /> Add List
        </button>
      </nav>

      <section className="app-col rm-main">
        <header className="app-toolbar clear rm-toolbar" data-drag>
          <div className="tb-spacer" />
          <button className="tb-btn" title="Show or hide completed" onClick={() => setShowDone((v) => !v)} data-no-drag>
            <CheckCircle2 size={16} />
          </button>
          <button className="tb-btn" title="New Reminder" onClick={newReminder} data-no-drag disabled={isCompleted}>
            <Plus size={18} />
          </button>
        </header>
        <div className="rm-head" data-drag>
          <h1 style={{ color: headColor }}>{heading}</h1>
          {!groups && <span className="rm-count" style={{ color: headColor }}>{visible.filter((r) => !r.done || isCompleted).length}</span>}
        </div>
        {!isCompleted && !searching && (
          <div className="rm-done-bar">
            <span>{doneHere} Completed</span>
            <span>·</span>
            {doneHere > 0 && (
              <button
                className="link"
                onClick={() => {
                  for (const r of items) if (r.done && matches(sel, r)) remove(r.id);
                }}
              >
                Clear
              </button>
            )}
            <div className="tb-spacer" />
            <button className="link" onClick={() => setShowDone((v) => !v)}>
              {showDone ? 'Hide' : 'Show'}
            </button>
          </div>
        )}
        <div
          className="rm-items"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isCompleted) newReminder();
          }}
        >
          {groups
            ? groups.map(([key, g]) => (
                <div key={key} className="rm-group">
                  <div className="rm-group-title" style={{ color: g.color }}>
                    {g.title}
                  </div>
                  {g.items.map(row)}
                  {g.items.length === 0 && <div className="rm-none">No Reminders</div>}
                </div>
              ))
            : visible.map(row)}
          {!groups && visible.length === 0 && (
            <div className="empty-state">{searching ? 'No Results' : isCompleted ? 'No Completed Reminders' : 'No Reminders'}</div>
          )}
        </div>
      </section>

      {prompt && (
        <PromptSheet
          title={prompt.mode === 'new' ? 'New List' : 'Rename List'}
          initial={prompt.mode === 'rename' ? (lists.find((l) => l.id === prompt.id)?.name ?? '') : ''}
          placeholder="List Name"
          okLabel={prompt.mode === 'new' ? 'Create' : 'Rename'}
          onCancel={() => setPrompt(null)}
          onOk={(name) => {
            if (prompt.mode === 'new') setSel({ list: addList(name, color) });
            else renameList(prompt.id, name);
            setPrompt(null);
          }}
        >
          {prompt.mode === 'new' && (
            <div className="rm-colors">
              {LIST_COLORS.map((c) => (
                <button type="button" key={c} className={c === color ? 'on' : ''} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} />
              ))}
            </div>
          )}
        </PromptSheet>
      )}
    </div>
  );
}

function ReminderRow(p: {
  r: Reminder;
  color: string;
  listName?: string;
  selected: boolean;
  editing: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onFinish: (title: string) => void;
  onToggle: () => void;
  onPatch: (patch: Partial<Reminder>) => void;
  onNext: () => void;
  /** Screen coordinates of the context-menu click. */
  onMenu: (x: number, y: number) => void;
}) {
  const { r } = p;
  const [title, setTitle] = useState(r.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setTitle(r.title), [r.title]);
  useEffect(() => {
    if (p.editing) input.current?.focus();
  }, [p.editing]);
  const overdue = !!r.due && !r.done && r.due < ymd(new Date());

  return (
    <div
      className={`rm-item${p.selected ? ' selected' : ''}${r.done ? ' done' : ''}`}
      onClick={p.onSelect}
      onDoubleClick={p.onEdit}
      onContextMenu={(e) => {
        e.preventDefault();
        const pt = eventPoint(e.nativeEvent);
        p.onMenu(pt.x, pt.y);
      }}
      draggable={!p.editing}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-yourmac-reminder', r.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <button
        className="rm-check"
        style={{ ['--c' as string]: p.color }}
        aria-label={r.done ? 'Mark as not completed' : 'Mark as completed'}
        onClick={(e) => {
          e.stopPropagation();
          p.onToggle();
        }}
      >
        {r.done && <span />}
      </button>
      <div className="rm-body">
        {p.editing ? (
          <input
            ref={input}
            className="rm-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => p.onFinish(title)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const t = title;
                p.onFinish(t);
                if (t.trim()) p.onNext();
              } else if (e.key === 'Escape') {
                setTitle(r.title);
                p.onFinish(r.title);
              }
            }}
          />
        ) : (
          <div className="rm-title">{r.title || 'New Reminder'}</div>
        )}
        {p.selected && !r.done ? (
          <div className="rm-details" onClick={(e) => e.stopPropagation()}>
            <input
              className="rm-notes"
              placeholder="Notes"
              value={r.notes ?? ''}
              onChange={(e) => p.onPatch({ notes: e.target.value || undefined })}
            />
            <div className="rm-chips">
              <label className={`rm-chip${r.due ? ' on' : ''}`}>
                <Calendar size={11} />
                <input type="date" value={r.due ?? ''} onChange={(e) => p.onPatch({ due: e.target.value || undefined })} />
              </label>
              <button className={`rm-chip${r.flagged ? ' on flag' : ''}`} onClick={() => p.onPatch({ flagged: !r.flagged })}>
                <Flag size={11} /> {r.flagged ? 'Flagged' : 'Flag'}
              </button>
              {r.due && (
                <button className="rm-chip" onClick={() => p.onPatch({ due: undefined })} title="Remove date">
                  <Trash2 size={11} />
                </button>
              )}
            </div>
          </div>
        ) : (
          (r.notes || r.due || p.listName) && (
            <div className="rm-meta">
              {p.listName && <span>{p.listName}</span>}
              {r.due && <span className={overdue ? 'overdue' : ''}>{dueLabel(r.due)}</span>}
              {r.notes && <span className="rm-meta-notes">{r.notes}</span>}
            </div>
          )
        )}
      </div>
      {r.flagged && <Flag size={13} className="rm-flag" fill="currentColor" />}
    </div>
  );
}
