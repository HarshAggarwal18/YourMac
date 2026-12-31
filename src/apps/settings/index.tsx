import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Avatar } from '../../shell/Screens';
import { useAppMenus } from '../../system/menus';
import { score } from '../../system/search';
import { useSettings } from '../../system/settings';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { PANE_CONTENT } from './content';
import { PANES } from './panes';
import { PaneIcon } from './ui';
import './settings.css';

export default function SystemSettings({ windowId, props }: AppProps) {
  const win = useWindow();
  const initial = typeof props.pane === 'string' && PANE_CONTENT[props.pane] ? props.pane : 'appearance';
  const [nav, setNav] = useState({ list: [initial], idx: 0 });
  const [query, setQuery] = useState('');
  const pane = nav.list[nav.idx];
  const def = PANES.find((p) => p.id === pane)!;
  const userName = useSettings((s) => s.userName);

  const go = (id: string) =>
    setNav((n) => (n.list[n.idx] === id ? n : { list: [...n.list.slice(0, n.idx + 1), id], idx: n.idx + 1 }));

  useEffect(() => {
    if (typeof props.pane === 'string' && PANE_CONTENT[props.pane]) go(props.pane);
  }, [props.pane]);

  useEffect(() => {
    win.setTitle(def.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.title]);

  const visible = useMemo(() => {
    const q = query.trim();
    if (!q) return PANES;
    return PANES.filter((p) => score(q, p.title, p.keywords) > 0);
  }, [query]);

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'View',
        items: [
          { label: 'Back', shortcut: '⌘[', disabled: nav.idx === 0, action: () => setNav((n) => ({ ...n, idx: Math.max(0, n.idx - 1) })) },
          { label: 'Forward', shortcut: '⌘]', disabled: nav.idx >= nav.list.length - 1, action: () => setNav((n) => ({ ...n, idx: Math.min(n.list.length - 1, n.idx + 1) })) },
          { separator: true },
          ...PANES.map((p) => ({ label: p.title, checked: p.id === pane, action: () => go(p.id) })),
        ],
      },
    ],
    [pane, nav],
  );

  const Content = PANE_CONTENT[pane];
  let lastGroup = -1;
  return (
    <div className="app system-settings" data-testid="settings">
      <nav className="app-sidebar st-sidebar" data-drag>
        <label className="tb-search st-search">
          <Search size={13} />
          <input
            value={query}
            placeholder="Search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && visible[0]) go(visible[0].id);
              if (e.key === 'Escape') setQuery('');
            }}
            aria-label="Search settings"
          />
          {query && (
            <button className="tb-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={11} strokeWidth={3} />
            </button>
          )}
        </label>
        <div className={`st-account sb-item${pane === 'users' ? ' selected' : ''}`} onClick={() => go('users')}>
          <Avatar size={32} />
          <div>
            <div className="st-account-name">{userName}</div>
            <div className="st-account-sub">Local Account</div>
          </div>
        </div>
        {visible.map((p) => {
          const gap = p.group !== lastGroup && lastGroup !== -1;
          lastGroup = p.group;
          const Icon = p.icon;
          return (
            <div key={p.id}>
              {gap && <div className="st-gap" />}
              <div className={`sb-item st-item${p.id === pane ? ' selected' : ''}`} onClick={() => go(p.id)}>
                <PaneIcon color={p.color}>
                  <Icon size={13} color="#fff" strokeWidth={2.2} />
                </PaneIcon>
                <span>{p.title}</span>
              </div>
            </div>
          );
        })}
        {!visible.length && <div className="st-none">No Results</div>}
      </nav>
      <div className="app-col st-main">
        <div className="app-toolbar" data-drag>
          <div className="tb-group">
            <button className="tb-btn" disabled={nav.idx === 0} onClick={() => setNav((n) => ({ ...n, idx: n.idx - 1 }))} aria-label="Back">
              <ChevronLeft size={20} />
            </button>
            <button className="tb-btn" disabled={nav.idx >= nav.list.length - 1} onClick={() => setNav((n) => ({ ...n, idx: n.idx + 1 }))} aria-label="Forward">
              <ChevronRight size={20} />
            </button>
          </div>
          <div className="tb-title" data-drag>
            {def.title}
          </div>
        </div>
        <div className="st-content" key={pane}>
          <Content />
        </div>
      </div>
    </div>
  );
}
