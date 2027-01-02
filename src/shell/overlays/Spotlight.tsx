import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isInternalAppShown } from '../../apps/availability';
import { APPS } from '../../apps/registry';
import { PANES } from '../../apps/settings/panes';
import { AppIcon, NativeAppIcon } from '../../icons/AppIcon';
import { fromExternal } from '../../icons/custom/subject';
import { launchApp } from '../../system/appLaunch';
import { convert, evaluate, formatNumber, looksLikeMath } from '../../system/calc';
import { formatSize, fs, kindOf, paths, TEXT_EXT, type FsEntry } from '../../system/fs';
import { frecencyBoost, recordLaunch } from '../../system/frecency';
import { native } from '../../system/native';
import { power } from '../../system/power';
import { compareRank, rankApps, score } from '../../system/search';
import { useSettings, type SettingsState } from '../../system/settings';
import { sys, useSystem } from '../../system/store';
import { copyText } from '../../system/surface';
import { entryIcon, EntryThumb } from '../DesktopIcons';
import { openEntry, revealInFinder } from '../open';
import { usePresence } from '../usePresence';

interface Result {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  icon: ReactNode;
  score: number;
  run: () => void;
  reveal?: () => void;
  preview?: ReactNode;
}

const GROUP_ORDER = ['Top Hit', 'Calculator', 'Conversion', 'Applications', 'System Settings', 'Commands', 'Folders', 'Documents', 'Web'];

const SEARCH_ENGINES: Record<SettingsState['searchEngine'], { name: string; url: string }> = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
};

/**
 * What Spotlight calls a Windows app in its preview. Typed structurally so it
 * accepts ExternalApp both before and after the helper reports `kind`.
 */
function windowsKind(app: { name: string; kind?: string }): string {
  return app.kind === 'web' ? 'Web app' : 'Application';
}

function Glyph({ children, color }: { children: ReactNode; color: string }) {
  return (
    <div className="sp-glyph" style={{ background: color }}>
      {children}
    </div>
  );
}

function commands(): { title: string; keywords: string[]; run: () => void }[] {
  const set = useSettings.getState();
  return [
    { title: 'Lock Screen', keywords: ['lock'], run: () => power.lock() },
    { title: 'Sleep', keywords: ['sleep'], run: () => power.sleep() },
    { title: 'Restart', keywords: ['reboot'], run: () => power.confirm('restart') },
    { title: 'Shut Down', keywords: ['power off', 'quit'], run: () => power.confirm('shutdown') },
    { title: 'Mission Control', keywords: ['windows', 'spaces'], run: () => sys().setOverlay('mission') },
    { title: 'Show Desktop', keywords: ['desktop'], run: () => sys().setOverlay('desktop') },
    {
      title: set.appearance === 'dark' ? 'Turn Off Dark Mode' : 'Turn On Dark Mode',
      keywords: ['dark mode', 'light mode', 'theme', 'toggle'],
      run: () => set.set({ appearance: set.appearance === 'dark' ? 'light' : 'dark', appearanceChosen: true }),
    },
    { title: set.focusMode ? 'Turn Off Do Not Disturb' : 'Turn On Do Not Disturb', keywords: ['focus', 'dnd'], run: () => set.set({ focusMode: !set.focusMode }) },
    { title: 'Empty Trash', keywords: ['trash', 'bin'], run: () => void import('../../system/menus').then((m) => m.confirmEmptyTrash()) },
    { title: 'Force Quit Applications', keywords: ['kill', 'task manager'], run: () => sys().setOverlay('forcequit') },
    { title: 'About This Mac', keywords: ['version', 'system information', 'specs'], run: () => sys().launch('about') },
  ];
}

export function Spotlight() {
  const open = useSystem((s) => s.overlay === 'spotlight');
  const { mounted, closing } = usePresence(open, 150);
  if (!mounted) return null;
  return <SpotlightPanel closing={closing} />;
}

function SpotlightPanel({ closing }: { closing: boolean }) {
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<FsEntry[]>([]);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const externalApps = useSystem((s) => s.externalApps);
  const searchEngine = useSettings((s) => s.searchEngine);
  const close = () => sys().setOverlay(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // File search is debounced; everything else is instant.
  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setFiles([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void fs
        .search(query, 30)
        .then((r) => alive && setFiles(r))
        .catch(() => undefined);
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  const results = useMemo<Result[]>(() => {
    const query = q.trim();
    if (!query) return [];
    const out: Result[] = [];
    const done = (fn: () => void) => () => {
      close();
      fn();
    };

    if (looksLikeMath(query)) {
      const v = evaluate(query.replace(/=$/, ''));
      if (v !== null) {
        const text = formatNumber(v);
        out.push({
          id: 'calc',
          group: 'Calculator',
          title: `${query} = ${text}`,
          icon: <AppIcon id="calculator" size={22} />,
          score: 2000,
          run: done(() => void copyText(String(v), inputRef.current).catch(() => undefined)),
          preview: (
            <div className="sp-preview-calc">
              <div className="muted">{query}</div>
              <div className="sp-big">= {text}</div>
              <div className="muted small">Press Return to copy the result.</div>
            </div>
          ),
        });
      }
    }
    const conv = convert(query);
    if (conv) {
      const text = `${formatNumber(conv.result)} ${conv.to}`;
      out.push({
        id: 'conv',
        group: 'Conversion',
        title: text,
        subtitle: `${formatNumber(conv.value)} ${conv.from}`,
        icon: <AppIcon id="calculator" size={22} />,
        score: 1900,
        run: done(() => void copyText(String(conv.result), inputRef.current).catch(() => undefined)),
        preview: (
          <div className="sp-preview-calc">
            <div className="muted">
              {formatNumber(conv.value)} {conv.from} =
            </div>
            <div className="sp-big">{text}</div>
          </div>
        ),
      });
    }

    // Built-in and Windows apps are ranked together by one matcher, so a
    // built-in copy never wins just for being built in.
    const candidates = [
      ...APPS.filter((a) => isInternalAppShown(a.id)).map((app) => ({ key: `app:${app.id}`, name: app.name, keywords: app.keywords, app })),
      ...externalApps.map((ext) => ({ key: `ext:${ext.target}`, name: ext.name, ext })),
    ];
    for (const { item, score: sc } of rankApps(query, candidates)) {
      const opened = (fn: () => void) =>
        done(() => {
          recordLaunch(item.key, query);
          fn();
        });
      if ('app' in item) {
        const a = item.app;
        out.push({
          id: item.key,
          group: 'Applications',
          title: a.name,
          icon: <AppIcon id={a.id} size={22} />,
          score: sc,
          run: opened(() => sys().launch(a.id)),
          reveal: done(() => sys().openWindow('finder', { path: '/Applications' })),
          preview: (
            <div className="sp-preview-item">
              <AppIcon id={a.id} size={128} />
              <div className="sp-preview-name">{a.name}</div>
              <div className="muted">Application</div>
            </div>
          ),
        });
      } else {
        const a = item.ext;
        out.push({
          id: item.key,
          group: 'Applications',
          title: a.name,
          icon: <NativeAppIcon src={a.icon} size={22} app={fromExternal(a)} />,
          score: sc,
          run: opened(() => void launchApp(a.target).catch((err: Error) => sys().notify({ appId: 'finder', title: `“${a.name}” couldn’t be opened`, body: err.message }))),
          preview: (
            <div className="sp-preview-item">
              <NativeAppIcon src={a.icon} size={128} app={fromExternal(a)} />
              <div className="sp-preview-name">{a.name}</div>
              <div className="muted">{windowsKind(a)}</div>
            </div>
          ),
        });
      }
    }
    for (const p of PANES) {
      const sc = score(query, p.title, p.keywords);
      if (sc) {
        const Icon = p.icon;
        out.push({
          id: `pane:${p.id}`,
          group: 'System Settings',
          title: p.title,
          icon: (
            <Glyph color={p.color}>
              <Icon size={13} color="#fff" strokeWidth={2.2} />
            </Glyph>
          ),
          score: sc - 100,
          run: done(() => sys().launch('settings', { pane: p.id })),
        });
      }
    }
    for (const c of commands()) {
      const sc = score(query, c.title, c.keywords);
      if (sc)
        out.push({
          id: `cmd:${c.title}`,
          group: 'Commands',
          title: c.title,
          icon: <AppIcon id="settings" size={22} />,
          score: sc - 150,
          run: done(c.run),
        });
    }
    for (const f of files) {
      const key = `file:${f.path}`;
      // The file search already matched these, so the learned boost only re-orders them.
      const sc = (score(query, f.name) || 100) + frecencyBoost(key, query);
      out.push({
        id: key,
        group: f.kind === 'dir' ? 'Folders' : 'Documents',
        title: f.name,
        subtitle: paths.dirname(f.path).replace(fs.dirs.home, '~'),
        icon: entryIcon(f, 22),
        score: sc - 200,
        run: done(() => {
          recordLaunch(key, query);
          openEntry(f);
        }),
        reveal: done(() => revealInFinder(f.path)),
        preview: <FilePreview entry={f} />,
      });
    }
    const engine = SEARCH_ENGINES[searchEngine] ?? SEARCH_ENGINES.google;
    const url = engine.url + encodeURIComponent(query);
    out.push({
      id: 'web',
      group: 'Web',
      title: `Search the web for “${query}”`,
      subtitle: engine.name,
      icon: <AppIcon id="browser" size={22} />,
      score: -1000,
      // The desktop app hands searches to the person's own default browser;
      // only the browser build has nothing but the built-in one.
      run: done(() => {
        if (native) void native.shell.openExternal(url).catch(() => undefined);
        else sys().launch('browser', { url });
      }),
    });

    out.sort((a, b) => compareRank(a.score, a.title, b.score, b.title));
    // Only a real match is promoted to Top Hit; otherwise it stays in its own
    // group (with nothing else matching, that leaves the web search row).
    const top = out[0] && out[0].score > 0 ? out[0] : undefined;
    const grouped: Result[] = [];
    if (top) grouped.push({ ...top, group: 'Top Hit' });
    for (const g of GROUP_ORDER.slice(1)) {
      grouped.push(...out.filter((r) => r.group === g && r !== top).slice(0, g === 'Documents' ? 8 : 5));
    }
    return grouped;
  }, [q, files, externalApps, searchEngine]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.sp-row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(results.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = results[sel];
      if (!r) return;
      if ((e.ctrlKey || e.metaKey) && r.reveal) r.reveal();
      else r.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (q) setQ('');
      else close();
    }
  };

  const current = results[sel];
  let lastGroup = '';
  return (
    <div className="sp-backdrop" onPointerDown={close}>
      <div className={`spotlight${results.length ? ' has-results' : ''}${closing ? ' closing' : ''}`} onPointerDown={(e) => e.stopPropagation()} data-testid="spotlight">
        <div className="sp-search">
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
            <circle cx="9.5" cy="9.5" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M14.8 14.8l5 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="Spotlight Search"
            spellCheck={false}
            aria-label="Spotlight Search"
          />
          {current && q && <AppHint result={current} />}
        </div>
        {results.length > 0 && (
          <div className="sp-body">
            <div className="sp-list" ref={listRef}>
              {results.map((r, i) => {
                const header = r.group !== lastGroup ? r.group : null;
                lastGroup = r.group;
                return (
                  <div key={r.id + i}>
                    {header && <div className="sp-group">{header}</div>}
                    <div
                      className={`sp-row${i === sel ? ' selected' : ''}`}
                      onPointerEnter={() => setSel(i)}
                      onClick={() => r.run()}
                    >
                      <span className="sp-icon">{r.icon}</span>
                      <span className="sp-title">{r.title}</span>
                      {r.subtitle && <span className="sp-sub">{r.subtitle}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="sp-preview">
              {current?.preview ?? (
                <div className="sp-preview-item">
                  <div style={{ transform: 'scale(5.4)', margin: 50 }}>{current?.icon}</div>
                  <div className="sp-preview-name">{current?.title}</div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function AppHint({ result }: { result: Result }) {
  if (result.id === 'calc' || result.id === 'conv' || result.id === 'web') return null;
  return <span className="sp-hint">— {result.group === 'Top Hit' ? 'Open' : result.group}</span>;
}

function FilePreview({ entry }: { entry: FsEntry }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (entry.kind === 'file' && TEXT_EXT.includes(paths.extname(entry.name)) && entry.size < 200_000) {
      void fs.readText(entry.path).then((t) => setText(t.slice(0, 1200))).catch(() => undefined);
    }
  }, [entry]);
  return (
    <div className="sp-preview-item">
      {text !== null ? <pre className="sp-text">{text}</pre> : <EntryThumb entry={entry} size={128} />}
      <div className="sp-preview-name">{entry.name}</div>
      <div className="sp-meta">
        <span>Kind</span>
        <span>{kindOf(entry)}</span>
        {entry.kind === 'file' && (
          <>
            <span>Size</span>
            <span>{formatSize(entry.size)}</span>
          </>
        )}
        <span>Modified</span>
        <span>{entry.mtime ? new Date(entry.mtime).toLocaleString() : '—'}</span>
        <span>Where</span>
        <span>{paths.dirname(entry.path).replace(fs.dirs.home, '~')}</span>
      </div>
    </div>
  );
}
