import { ChevronLeft, ChevronRight, ExternalLink, Globe, Lock, Plus, RotateCw, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useAppMenus } from '../../system/menus';
import { native } from '../../system/native';
import { sys } from '../../system/store';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './browser.css';

/** Electron's <webview>, available in the desktop build. */
interface WebviewEl extends HTMLElement {
  src: string;
  goBack(): void;
  goForward(): void;
  reload(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
  getTitle(): string;
}

interface Tab {
  id: string;
  url: string; // '' = start page
  title: string;
  history: string[];
  idx: number;
  loading: boolean;
}

const START = '';
const FAVORITES: { name: string; url: string; color: string; letter: string }[] = [
  { name: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Main_Page', color: '#3a3a3c', letter: 'W' },
  { name: 'YourMac on GitHub', url: 'https://github.com/HarshAggarwal18/YourMac', color: '#24292f', letter: 'G' },
  { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/export/embed.html', color: '#7ebc6f', letter: 'M' },
  { name: 'MDN Web Docs', url: 'https://developer.mozilla.org/', color: '#1b1b1b', letter: 'M' },
  { name: 'DuckDuckGo', url: 'https://duckduckgo.com/', color: '#de5833', letter: 'D' },
  { name: 'Archive.org', url: 'https://archive.org/', color: '#5c5c5c', letter: 'A' },
];

let tabSeq = 0;
const newTab = (url = START): Tab => ({ id: `t${++tabSeq}`, url, title: url ? hostOf(url) : 'Start Page', history: [url], idx: 0, loading: !!url });

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Turn what was typed into a URL: a web address or a search. */
export function toUrl(input: string): string {
  const t = input.trim();
  if (!t) return START;
  if (/^(https?|data|blob|file):/i.test(t)) return t;
  if (/^localhost(:\d+)?(\/|$)/.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

export default function Browser({ windowId, props }: AppProps) {
  const win = useWindow();
  const [tabs, setTabs] = useState<Tab[]>(() => [newTab(typeof props.url === 'string' ? toUrl(props.url) : START)]);
  const [active, setActive] = useState(tabs[0].id);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const views = useRef<Record<string, WebviewEl | HTMLIFrameElement | null>>({});
  const tab = tabs.find((t) => t.id === active) ?? tabs[0];

  const patch = (id: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  useEffect(() => {
    if (typeof props.url === 'string') {
      const t = newTab(toUrl(props.url));
      setTabs((ts) => [...ts.filter((x) => x.url !== START || ts.length > 1 || x.id !== ts[0].id), t]);
      setActive(t.id);
    }
  }, [props.url]);

  // Local HTML files opened from Finder.
  useEffect(() => {
    if (typeof props.path !== 'string') return;
    void import('../../system/fs').then(({ fs }) => fs.url(props.path as string).then((u) => addTab(u)).catch(() => undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.path]);

  useEffect(() => {
    if (!editing) setAddress(tab.url);
  }, [tab.url, editing]);

  useEffect(() => {
    win.setTitle(tab.title || 'Browser');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.title]);

  // Wire up webview events in the desktop build.
  useEffect(() => {
    if (!native) return;
    const cleanups: (() => void)[] = [];
    for (const t of tabs) {
      const el = views.current[t.id] as WebviewEl | null;
      if (!el || (el as unknown as { _wired?: boolean })._wired) continue;
      (el as unknown as { _wired?: boolean })._wired = true;
      const onNav = () => {
        const url = el.getURL();
        setTabs((ts) =>
          ts.map((x) => {
            if (x.id !== t.id) return x;
            if (x.history[x.idx] === url) return x;
            const history = [...x.history.slice(0, x.idx + 1), url];
            return { ...x, url, history, idx: history.length - 1 };
          }),
        );
      };
      const onTitle = (e: Event) => patch(t.id, { title: (e as Event & { title: string }).title });
      const onStart = () => patch(t.id, { loading: true });
      const onStop = () => patch(t.id, { loading: false });
      el.addEventListener('did-navigate', onNav);
      el.addEventListener('did-navigate-in-page', onNav);
      el.addEventListener('page-title-updated', onTitle);
      el.addEventListener('did-start-loading', onStart);
      el.addEventListener('did-stop-loading', onStop);
      cleanups.push(() => {
        el.removeEventListener('did-navigate', onNav);
        el.removeEventListener('did-navigate-in-page', onNav);
        el.removeEventListener('page-title-updated', onTitle);
        el.removeEventListener('did-start-loading', onStart);
        el.removeEventListener('did-stop-loading', onStop);
      });
    }
    return () => cleanups.forEach((c) => c());
  }, [tabs]);

  const navigate = (url: string, id = tab.id) => {
    setTabs((ts) =>
      ts.map((t) => {
        if (t.id !== id) return t;
        const history = [...t.history.slice(0, t.idx + 1), url];
        return { ...t, url, title: url ? hostOf(url) : 'Start Page', history, idx: history.length - 1, loading: !!url };
      }),
    );
  };

  const canBack = native ? tab.idx > 0 : tab.idx > 0;
  const canForward = tab.idx < tab.history.length - 1;
  const go = (d: -1 | 1) => {
    const el = views.current[tab.id];
    if (native && el && tab.url && tab.history[tab.idx + d]) {
      const wv = el as WebviewEl;
      if (d < 0 && wv.canGoBack()) return wv.goBack();
      if (d > 0 && wv.canGoForward()) return wv.goForward();
    }
    const idx = tab.idx + d;
    if (idx < 0 || idx >= tab.history.length) return;
    const url = tab.history[idx];
    patch(tab.id, { idx, url, title: url ? hostOf(url) : 'Start Page', loading: !!url });
  };
  const reload = () => {
    const el = views.current[tab.id];
    if (!el || !tab.url) return;
    if (native) (el as WebviewEl).reload();
    else {
      const f = el as HTMLIFrameElement;
      const src = f.src;
      f.src = 'about:blank';
      requestAnimationFrame(() => (f.src = src));
    }
  };
  const addTab = (url = START) => {
    const t = newTab(url);
    setTabs((ts) => [...ts, t]);
    setActive(t.id);
    if (!url) requestAnimationFrame(() => addressRef.current?.focus());
  };
  const closeTab = (id: string) => {
    if (tabs.length === 1) return win.close();
    const i = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (id === active) setActive(rest[Math.max(0, i - 1)].id);
  };
  const openOutside = () => {
    if (!tab.url) return;
    if (native) void native.shell.openExternal(tab.url);
    else window.open(tab.url, '_blank', 'noopener');
  };

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'File',
        items: [
          { label: 'New Window', shortcut: '⌘N', action: () => sys().openWindow('browser') },
          { label: 'New Tab', shortcut: '⌘T', action: () => addTab() },
          { label: 'Open Location…', shortcut: '⌘L', action: () => addressRef.current?.select() },
          { separator: true },
          { label: 'Close Tab', shortcut: '⌘W', action: () => closeTab(tab.id) },
          { label: 'Close Window', shortcut: '⇧⌘W', action: () => win.close() },
          { separator: true },
          { label: native ? 'Open in Default Browser' : 'Open in New Browser Tab', disabled: !tab.url, action: openOutside },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Reload Page', shortcut: '⌘R', disabled: !tab.url, action: reload },
          { separator: true },
          { label: 'Show Start Page', action: () => navigate(START) },
        ],
      },
      {
        title: 'History',
        items: [
          { label: 'Back', shortcut: '⌘[', disabled: !canBack, action: () => go(-1) },
          { label: 'Forward', shortcut: '⌘]', disabled: !canForward, action: () => go(1) },
        ],
      },
      {
        title: 'Window',
        items: tabs.map((t, i) => ({
          label: t.title || 'Start Page',
          shortcut: i < 9 ? `⌘${i + 1}` : undefined,
          checked: t.id === active,
          action: () => setActive(t.id),
        })),
      },
    ],
    [tabs, active, canBack, canForward],
  );

  const secure = tab.url.startsWith('https://');
  return (
    <div className="app-col browser" data-testid="browser">
      <div className="app-toolbar with-lights br-toolbar" data-drag>
        <div className="tb-group">
          <button className="tb-btn" disabled={!canBack} onClick={() => go(-1)} aria-label="Back">
            <ChevronLeft size={20} />
          </button>
          <button className="tb-btn" disabled={!canForward} onClick={() => go(1)} aria-label="Forward">
            <ChevronRight size={20} />
          </button>
        </div>
        <div className="tb-spacer" data-drag />
        <form
          className={`br-address${editing ? ' editing' : ''}`}
          onSubmit={(e) => {
            e.preventDefault();
            navigate(toUrl(address));
            setEditing(false);
            addressRef.current?.blur();
          }}
        >
          {!editing && tab.url ? secure ? <Lock size={11} className="br-lock" /> : <Globe size={12} className="br-lock" /> : <Search size={12} className="br-lock" />}
          <input
            ref={addressRef}
            value={editing ? address : tab.url ? hostOf(tab.url) : ''}
            placeholder="Search or enter website name"
            onFocus={(e) => {
              setEditing(true);
              setAddress(tab.url);
              requestAnimationFrame(() => e.target.select());
            }}
            onBlur={() => setEditing(false)}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setAddress(tab.url), addressRef.current?.blur())}
            aria-label="Address"
            spellCheck={false}
          />
          {tab.url && !editing && (
            <button type="button" className="br-reload" onClick={reload} aria-label="Reload">
              <RotateCw size={12} className={tab.loading ? 'spin' : ''} />
            </button>
          )}
          {tab.loading && tab.url && <span className="br-progress" />}
        </form>
        <div className="tb-spacer" data-drag />
        <button className="tb-btn" onClick={openOutside} disabled={!tab.url} aria-label="Open outside" title={native ? 'Open in default browser' : 'Open in a new browser tab'}>
          <ExternalLink size={16} />
        </button>
        <button className="tb-btn" onClick={() => addTab()} aria-label="New tab" title="New Tab">
          <Plus size={18} />
        </button>
      </div>
      {tabs.length > 1 && (
        <div className="br-tabs">
          {tabs.map((t) => (
            <div key={t.id} className={`br-tab${t.id === active ? ' active' : ''}`} onClick={() => setActive(t.id)} onAuxClick={(e) => e.button === 1 && closeTab(t.id)}>
              <button
                className="br-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                aria-label="Close tab"
              >
                <X size={11} strokeWidth={2.5} />
              </button>
              <span>{t.title || 'Start Page'}</span>
            </div>
          ))}
        </div>
      )}
      <div className="br-content">
        {tabs.map((t) => (
          <div key={t.id} className="br-page" style={{ display: t.id === active ? undefined : 'none' }}>
            {t.url === START ? (
              <StartPage onOpen={(u) => navigate(u, t.id)} />
            ) : native ? (
              <webview
                ref={(el) => {
                  views.current[t.id] = el as unknown as WebviewEl | null;
                }}
                src={t.url}
                partition="persist:browser"
                allowpopups
                className="br-frame"
              />
            ) : (
              <>
                <iframe
                  ref={(el) => {
                    views.current[t.id] = el;
                  }}
                  src={t.url}
                  title={t.title}
                  className="br-frame"
                  // Web pages keep their own origin; local documents get an opaque one so
                  // they can never reach YourMac's storage.
                  sandbox={`allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads${/^https?:/i.test(t.url) && !t.url.startsWith(location.origin) ? ' allow-same-origin' : ''}`}
                  referrerPolicy="no-referrer"
                  onLoad={() => patch(t.id, { loading: false })}
                />
                <div className="br-hint">
                  Many websites refuse to load inside another page. If this one stays blank,
                  <button className="link" onClick={openOutside}>
                    open it in a new tab
                  </button>
                  , or use the desktop build for full browsing.
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function StartPage({ onOpen }: { onOpen: (url: string) => void }) {
  return (
    <div className="br-start">
      <h2>Favorites</h2>
      <div className="br-favs">
        {FAVORITES.map((f) => (
          <button key={f.url} className="br-fav" onClick={() => onOpen(f.url)}>
            <span className="br-fav-icon" style={{ background: f.color }}>
              {f.letter}
            </span>
            <span className="br-fav-name">{f.name}</span>
          </button>
        ))}
      </div>
      <p className="br-start-note">
        {native
          ? 'Pages open in an isolated browsing session that is kept separate from YourMac itself.'
          : 'You are using the browser version. Sites that forbid embedding (most big sites) can’t be shown here; the desktop build browses everything.'}
      </p>
    </div>
  );
}
