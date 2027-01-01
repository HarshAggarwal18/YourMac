import { useEffect, useState } from 'react';
import { evaluate, formatNumber } from '../../system/calc';
import { useAppMenus } from '../../system/menus';
import { copyText, readText, useSurfaceWindow } from '../../system/surface';
import type { AppProps, MenuDef } from '../../system/types';
import { useWindow } from '../../system/window-context';
import './calculator.css';

type Op = '+' | '−' | '×' | '÷';
const OPS: Record<Op, string> = { '+': '+', '−': '-', '×': '*', '÷': '/' };

interface State {
  /** Completed part of the expression, e.g. "2 + 3 ×" as tokens. */
  tokens: string[];
  entry: string;
  pendingOp: Op | null;
  justEvaluated: boolean;
  error: boolean;
}

const INITIAL: State = { tokens: [], entry: '0', pendingOp: null, justEvaluated: false, error: false };

function display(entry: string): string {
  if (entry === 'Error') return entry;
  const neg = entry.startsWith('-');
  const body = neg ? entry.slice(1) : entry;
  const [int, frac] = body.split('.');
  const grouped = Number(int).toLocaleString('en-US');
  return (neg ? '-' : '') + grouped + (frac !== undefined ? '.' + frac : '');
}

function toEntry(n: number): string {
  if (!Number.isFinite(n)) return 'Error';
  const s = formatNumber(n, 9).replace(/,/g, '');
  return s;
}

export default function Calculator({ windowId }: AppProps) {
  const win = useWindow();
  const surfaceWin = useSurfaceWindow();
  const [st, setSt] = useState<State>(INITIAL);
  const [pressed, setPressed] = useState<string | null>(null);

  const digit = (d: string) =>
    setSt((s) => {
      if (s.error) s = INITIAL;
      if (s.justEvaluated) s = { ...INITIAL };
      if (s.pendingOp) s = { ...s, tokens: [...s.tokens, OPS[s.pendingOp]], pendingOp: null, entry: '0' };
      const digits = s.entry.replace(/[-.]/g, '');
      if (digits.length >= 9) return s;
      if (d === '.') return s.entry.includes('.') ? s : { ...s, entry: s.entry + '.' };
      return { ...s, entry: s.entry === '0' ? d : s.entry === '-0' ? '-' + d : s.entry + d };
    });

  const op = (o: Op) =>
    setSt((s) => {
      if (s.error) return s;
      if (s.pendingOp) return { ...s, pendingOp: o };
      // Show the running value so far, like a Mac calculator.
      const tokens = [...s.tokens, s.entry];
      const partial = evaluate(tokens.join(' '));
      return { tokens, entry: partial === null ? s.entry : toEntry(partial), pendingOp: o, justEvaluated: false, error: false };
    });

  const equals = () =>
    setSt((s) => {
      if (s.error || (!s.tokens.length && !s.pendingOp)) return { ...s, justEvaluated: true };
      const tokens = s.pendingOp ? s.tokens : [...s.tokens, s.entry];
      const v = evaluate(tokens.join(' '));
      if (v === null || !Number.isFinite(v)) return { ...INITIAL, entry: 'Error', error: true };
      return { ...INITIAL, entry: toEntry(v), justEvaluated: true };
    });

  const clear = () => setSt((s) => (s.entry !== '0' && !s.justEvaluated && !s.error ? { ...s, entry: '0' } : INITIAL));
  const negate = () => setSt((s) => (s.error ? s : { ...s, entry: s.entry.startsWith('-') ? s.entry.slice(1) : '-' + s.entry, justEvaluated: false }));
  const percent = () =>
    setSt((s) => {
      if (s.error) return s;
      const n = parseFloat(s.entry) / 100;
      return { ...s, entry: toEntry(n), justEvaluated: false };
    });
  const backspace = () =>
    setSt((s) => {
      if (s.error || s.justEvaluated || s.pendingOp) return s;
      const e = s.entry.length <= 1 || (s.entry.length === 2 && s.entry.startsWith('-')) ? '0' : s.entry.slice(0, -1);
      return { ...s, entry: e };
    });

  const flash = (k: string) => {
    setPressed(k);
    setTimeout(() => setPressed((p) => (p === k ? null : p)), 120);
  };

  useEffect(() => {
    if (!win.focused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      let handled = true;
      if (/^[0-9]$/.test(k)) (digit(k), flash(k));
      else if (k === '.' || k === ',') (digit('.'), flash('.'));
      else if (k === '+') (op('+'), flash('+'));
      else if (k === '-') (op('−'), flash('−'));
      else if (k === '*' || k === 'x') (op('×'), flash('×'));
      else if (k === '/') (op('÷'), flash('÷'));
      else if (k === 'Enter' || k === '=') (equals(), flash('='));
      else if (k === 'Escape' || k === 'Delete') (clear(), flash('AC'));
      else if (k === 'Backspace') backspace();
      else if (k === '%') (percent(), flash('%'));
      else handled = false;
      if (handled) e.preventDefault();
    };
    surfaceWin.addEventListener('keydown', onKey);
    return () => surfaceWin.removeEventListener('keydown', onKey);
  }, [win.focused, surfaceWin]);

  useAppMenus(
    windowId,
    (): MenuDef[] => [
      {
        title: 'Edit',
        items: [
                  { label: 'Copy', shortcut: '⌘C', action: () => void copyText(st.entry).catch(() => undefined) },
          {
            label: 'Paste',
            shortcut: '⌘V',
            action: () =>
              void Promise.resolve()
                .then(() => readText())
                .then((t) => {
                  const n = parseFloat(t.replace(/,/g, ''));
                  if (Number.isFinite(n)) setSt((s) => ({ ...s, entry: toEntry(n), justEvaluated: false }));
                })
                .catch(() => undefined),
          },
        ],
      },
    ],
    [st.entry],
  );

  const shown = display(st.entry);
  const size = shown.length > 9 ? Math.max(26, 46 - (shown.length - 9) * 3.6) : 46;
  const showAC = st.entry === '0' || st.justEvaluated || st.error;
  const key = (label: string, cls: string, action: () => void, id = label) => (
    <button key={id} className={`ck ${cls}${pressed === id ? ' pressed' : ''}${st.pendingOp === id ? ' active' : ''}`} onClick={() => (action(), flash(id))}>
      {label}
    </button>
  );

  return (
    <div className="calculator" data-drag data-testid="calculator">
      <div className="calc-display" data-drag>
        <span style={{ fontSize: size }} aria-live="polite">
          {shown}
        </span>
      </div>
      <div className="calc-keys">
        {key(showAC ? 'AC' : 'C', 'fn', clear, 'AC')}
        {key('+/−', 'fn', negate)}
        {key('%', 'fn', percent)}
        {key('÷', 'op', () => op('÷'))}
        {['7', '8', '9'].map((d) => key(d, 'num', () => digit(d)))}
        {key('×', 'op', () => op('×'))}
        {['4', '5', '6'].map((d) => key(d, 'num', () => digit(d)))}
        {key('−', 'op', () => op('−'))}
        {['1', '2', '3'].map((d) => key(d, 'num', () => digit(d)))}
        {key('+', 'op', () => op('+'))}
        {key('0', 'num zero', () => digit('0'))}
        {key('.', 'num', () => digit('.'))}
        {key('=', 'op', equals)}
      </div>
    </div>
  );
}
