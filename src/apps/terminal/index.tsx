import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fs, paths } from '../../system/fs';
import { useAppMenus } from '../../system/menus';
import { native } from '../../system/native';
import { useSettings } from '../../system/settings';
import { sys } from '../../system/store';
import { winOf } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import { complete, runLine, type ShellCtx } from './shell';
import './terminal.css';

interface Line {
  id: number;
  text: string;
  err?: boolean;
}

const THEMES = {
  basic: 'Basic',
  pro: 'Pro',
  homebrew: 'Homebrew',
  ocean: 'Ocean',
} as const;

let lineSeq = 0;
const LAST_LOGIN_KEY = 'yourmac.terminal.lastLogin';

function lastLoginLine(): string {
  const prev = localStorage.getItem(LAST_LOGIN_KEY);
  localStorage.setItem(LAST_LOGIN_KEY, String(Date.now()));
  const d = prev ? new Date(Number(prev)) : new Date();
  const s = d.toString().split(' ');
  return `Last login: ${s[0]} ${s[1]} ${s[2]} ${s[4]} on ttys000`;
}

/** Render text with the few ANSI codes the shell emits. */
function Ansi({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: { s: string; cls: string }[] = [];
    let cls = new Set<string>();
    const re = /\x1b\[([0-9;]*)m/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push({ s: text.slice(last, m.index), cls: [...cls].join(' ') });
      for (const code of m[1].split(';')) {
        if (code === '0' || code === '') cls = new Set();
        else if (code === '1') cls.add('a-bold');
        else if (code === '7') cls.add('a-inv');
        else if (/^3[0-7]$/.test(code)) {
          cls = new Set([...cls].filter((c) => !c.startsWith('a-c')));
          cls.add(`a-c${code[1]}`);
        }
      }
      last = re.lastIndex;
    }
    if (last < text.length) out.push({ s: text.slice(last), cls: [...cls].join(' ') });
    return out;
  }, [text]);
  return (
    <>
      {parts.map((p, i) =>
        p.cls ? (
          <span key={i} className={p.cls}>
            {p.s}
          </span>
        ) : (
          p.s
        ),
      )}
    </>
  );
}

export default function Terminal({ windowId, props }: AppProps) {
  const win = useWindow();
  const userName = useSettings((s) => s.userName);
  const host = useSettings((s) => s.computerName);
  const theme = useSettings((s) => s.terminalTheme);
  const fontSize = useSettings((s) => s.terminalFontSize);
  const [cwd, setCwd] = useState(typeof props.cwd === 'string' ? props.cwd : fs.dirs.home);
  const [lines, setLines] = useState<Line[]>(() => [{ id: ++lineSeq, text: lastLoginLine() }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState({ cols: 80, rows: 24 });
  const history = useRef<string[]>(JSON.parse(localStorage.getItem('yourmac.terminal.history') ?? '[]'));
  const histIdx = useRef<number | null>(null);
  const draft = useRef('');
  const runningId = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const user = userName.toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'guest';
  const hostTag = host.replace(/[^A-Za-z0-9-]/g, '') || 'YourMac';

  const env = useRef<Record<string, string>>({
    USER: user,
    HOST: hostTag,
    HOME: fs.dirs.home,
    SHELL: '/bin/zsh',
    TERM: 'xterm-256color',
    LANG: navigator.language.replace('-', '_') + '.UTF-8',
  });
  env.current.USER = user;
  env.current.HOST = hostTag;
  env.current.PWD = cwd;

  const write = useCallback((s: string, stream: 'out' | 'err' = 'out') => {
    if (!s) return;
    const parts = s.replace(/\r\n/g, '\n').split('\n');
    if (parts[parts.length - 1] === '') parts.pop();
    setLines((ls) => {
      const next = [...ls, ...parts.map((t) => ({ id: ++lineSeq, text: t, err: stream === 'err' }))];
      return next.length > 5000 ? next.slice(-5000) : next;
    });
  }, []);

  const shortDir = cwd === fs.dirs.home ? '~' : paths.basename(cwd) || '/';
  const prompt = `${user}@${hostTag} ${shortDir} % `;

  // Window title like Terminal: "user — -zsh — 80×24"
  useEffect(() => {
    win.setTitle(`${user} — ${busy ? 'running' : '-zsh'} — ${size.cols}×${size.rows}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, busy, size.cols, size.rows]);

  // Measure the grid size from the font.
  useLayoutEffect(() => {
    const el = rootRef.current;
    const m = measureRef.current;
    if (!el || !m) return;
    const update = () => {
      const cw = m.getBoundingClientRect().width / 10 || 7;
      const ch = m.getBoundingClientRect().height || 15;
      setSize({ cols: Math.max(20, Math.floor((el.clientWidth - 12) / cw)), rows: Math.max(5, Math.floor((el.clientHeight - 8) / ch)) });
    };
    update();
    const ro = new ((winOf(el) as Window & typeof globalThis).ResizeObserver)(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fontSize]);

  // Keep the prompt in view.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, input]);

  useEffect(() => {
    if (win.focused) inputRef.current?.focus({ preventScroll: true });
  }, [win.focused, busy]);

  // Native process output.
  useEffect(() => {
    if (!native) return;
    return native.shell.onOutput((id, chunk) => {
      if (id === runningId.current) write(chunk);
    });
  }, [write]);

  const ctx: ShellCtx = {
    cwd,
    setCwd: (p) => {
      setCwd(p);
      env.current.PWD = p;
    },
    env: env.current,
    history: history.current,
    cols: size.cols,
    clear: () => setLines([]),
    exit: () => {
      write('\n[Process completed]');
      setTimeout(() => win.close(), 400);
    },
  };

  const submit = async (lineText: string) => {
    write(prompt + lineText);
    setInput('');
    histIdx.current = null;
    const trimmed = lineText.trim();
    if (!trimmed) return;
    history.current.push(trimmed);
    if (history.current.length > 500) history.current.splice(0, history.current.length - 500);
    localStorage.setItem('yourmac.terminal.history', JSON.stringify(history.current));
    setBusy(true);
    try {
      await runLine(trimmed, ctx, {
        write,
        runNative: native
          ? async (command) => {
              const id = `${windowId}-${Date.now()}`;
              runningId.current = id;
              try {
                return await native!.shell.run(id, command, cwd);
              } finally {
                runningId.current = null;
              }
            }
          : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    const ctrl = e.ctrlKey && !e.altKey;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!busy) void submit(input);
    } else if (ctrl && e.key.toLowerCase() === 'c' && !winOf(e.currentTarget).getSelection()?.toString()) {
      e.preventDefault();
      if (busy && runningId.current && native) void native.shell.kill(runningId.current);
      write(prompt + input + '^C');
      setInput('');
    } else if (ctrl && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      setLines([]);
    } else if (ctrl && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      setInput('');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const r = await complete(input, ctx);
      if (r.options.length > 1 && r.line === input) {
        write(prompt + input);
        write(r.options.join('  '));
      }
      setInput(r.line);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const h = history.current;
      if (!h.length) return;
      if (histIdx.current === null) {
        draft.current = input;
        histIdx.current = h.length - 1;
      } else histIdx.current = Math.max(0, histIdx.current - 1);
      setInput(h[histIdx.current]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx.current === null) return;
      const h = history.current;
      if (histIdx.current >= h.length - 1) {
        histIdx.current = null;
        setInput(draft.current);
      } else {
        histIdx.current += 1;
        setInput(h[histIdx.current]);
      }
    }
  };

  const setFont = (n: number) => useSettings.getState().set({ terminalFontSize: Math.max(9, Math.min(28, n)) });
  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'Shell',
        items: [
          { label: 'New Window', shortcut: '⌘N', action: () => sys().openWindow('terminal', { cwd }) },
          { label: 'Close Window', shortcut: '⌘W', action: () => win.close() },
          { separator: true },
          {
            label: 'Profile',
            submenu: (Object.keys(THEMES) as (keyof typeof THEMES)[]).map((k) => ({
              label: THEMES[k],
              checked: theme === k,
              action: () => useSettings.getState().set({ terminalTheme: k }),
            })),
          },
          { separator: true },
          { label: 'Clear to Start', shortcut: '⌘K', action: () => setLines([]) },
        ],
      },
      {
        title: 'View',
        items: [
          { label: 'Default Font Size', shortcut: '⌘0', action: () => setFont(12) },
          { label: 'Bigger', shortcut: '⌘+', action: () => setFont(fontSize + 1) },
          { label: 'Smaller', shortcut: '⌘-', action: () => setFont(fontSize - 1) },
        ],
      },
    ],
    [cwd, theme, fontSize],
  );

  return (
    <div
      ref={rootRef}
      className={`terminal theme-${theme}`}
      style={{ fontSize }}
      onMouseUp={(e) => {
        if (!winOf(e.currentTarget).getSelection()?.toString()) inputRef.current?.focus({ preventScroll: true });
      }}
      data-testid="terminal"
    >
      <span ref={measureRef} className="term-measure" aria-hidden="true">
        MMMMMMMMMM
      </span>
      {lines.map((l) => (
        <div key={l.id} className={`term-line${l.err ? ' err' : ''}`}>
          <Ansi text={l.text} />
          {l.text === '' && '\u00a0'}
        </div>
      ))}
      {!busy || native ? (
        <div className="term-line term-input-line">
          {!busy && <span className="term-prompt">{prompt}</span>}
          <input
            ref={inputRef}
            className="term-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => void onKeyDown(e)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            aria-label="Terminal input"
          />
        </div>
      ) : null}
    </div>
  );
}
