/**
 * Menu shortcuts are written the Mac way ("⇧⌘N") and mapped to the keys of
 * the keyboard in use. On a PC: ⌘ → Ctrl, ⌥ → Alt, ⌃ → Ctrl, and ⌃⌘ → Ctrl+Alt
 * so the two never collide.
 */
import { isHTMLElement } from './surface';

export interface Combo {
  cmd: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** KeyboardEvent.code, or KeyboardEvent.key for named keys */
  code: string;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const SYMBOL_KEYS: Record<string, string> = {
  '⎋': 'Escape',
  '⌫': 'Backspace',
  '⌦': 'Delete',
  '↩': 'Enter',
  '⇥': 'Tab',
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  ',': 'Comma',
  '.': 'Period',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '=': 'Equal',
  '+': 'Equal',
  '-': 'Minus',
  '/': 'Slash',
  '?': 'Slash',
  '\\': 'Backslash',
  '`': 'Backquote',
  ';': 'Semicolon',
  "'": 'Quote',
};

const PC_NAMES: Record<string, string> = {
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Enter: 'Enter',
  Tab: 'Tab',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Comma: ',',
  Period: '.',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Slash: '/',
  Backslash: '\\',
  Backquote: '`',
  Semicolon: ';',
  Quote: "'",
};

export function parseShortcut(s: string): Combo {
  const c: Combo = { cmd: false, ctrl: false, alt: false, shift: false, code: '' };
  let rest = s;
  for (;;) {
    const ch = rest[0];
    if (ch === '⌘') c.cmd = true;
    else if (ch === '⌃') c.ctrl = true;
    else if (ch === '⌥') c.alt = true;
    else if (ch === '⇧') c.shift = true;
    else break;
    rest = rest.slice(1);
  }
  if (/^F\d{1,2}$/.test(rest)) c.code = rest;
  else if (rest === 'Space') c.code = 'Space';
  else if (SYMBOL_KEYS[rest]) c.code = SYMBOL_KEYS[rest];
  else if (/^[A-Za-z]$/.test(rest)) c.code = 'Key' + rest.toUpperCase();
  else if (/^\d$/.test(rest)) c.code = 'Digit' + rest;
  else c.code = rest;
  return c;
}

/** Physical modifier keys a shortcut needs on this keyboard. */
export function physical(c: Combo, mac = isMac) {
  if (mac) return { ctrl: c.ctrl, meta: c.cmd, alt: c.alt, shift: c.shift };
  return { ctrl: c.cmd || c.ctrl, meta: false, alt: c.alt || (c.cmd && c.ctrl), shift: c.shift };
}

function eventCode(e: KeyboardEvent): string {
  if (/^F\d{1,2}$/.test(e.key)) return e.key;
  if (['Escape', 'Backspace', 'Delete', 'Enter', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    return e.key;
  }
  return e.code;
}

export function matches(e: KeyboardEvent, shortcut: string | Combo, mac = isMac): boolean {
  const c = typeof shortcut === 'string' ? parseShortcut(shortcut) : shortcut;
  const p = physical(c, mac);
  if (e.ctrlKey !== p.ctrl || e.altKey !== p.alt || e.shiftKey !== p.shift) return false;
  if (mac && e.metaKey !== p.meta) return false;
  if (!mac && e.metaKey) return false;
  const code = eventCode(e);
  if (code === c.code) return true;
  // Numpad Enter and digits behave like the main keys.
  if (c.code === 'Enter' && e.code === 'NumpadEnter') return true;
  if (c.code.startsWith('Digit') && e.code === 'Numpad' + c.code.slice(5)) return true;
  return false;
}

/** "⇧⌘N" → "Ctrl+Shift+N" for hints on a PC keyboard. */
export function pcLabel(shortcut: string): string {
  const c = parseShortcut(shortcut);
  const p = physical(c, false);
  const parts: string[] = [];
  if (p.ctrl) parts.push('Ctrl');
  if (p.alt) parts.push('Alt');
  if (p.shift) parts.push('Shift');
  const key = c.code.startsWith('Key') ? c.code.slice(3) : c.code.startsWith('Digit') ? c.code.slice(5) : (PC_NAMES[c.code] ?? c.code);
  parts.push(key);
  return parts.join('+');
}

export function isEditable(el: EventTarget | null): boolean {
  if (!isHTMLElement(el)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly;
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    return !input.readOnly && !['checkbox', 'radio', 'range', 'button', 'submit', 'color'].includes(input.type);
  }
  return false;
}
