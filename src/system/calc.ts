/**
 * Safe arithmetic for Spotlight, Calculator and Terminal. A small
 * shunting-yard parser: no eval, no access to anything but numbers.
 */

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'lp' } | { t: 'rp' } | { t: 'fn'; v: string } | { t: 'comma' };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  ln: Math.log,
  log: Math.log10,
  log2: Math.log2,
  exp: Math.exp,
  min: Math.min,
  max: Math.max,
};
const CONSTS: Record<string, number> = { pi: Math.PI, π: Math.PI, e: Math.E, tau: Math.PI * 2 };
const PREC: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3, neg: 2.5 };
const RIGHT = new Set(['^', 'neg']);

function tokenize(src: string): Tok[] | null {
  const s = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/,(?=\d{3}\b)/g, '').toLowerCase();
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i));
    if (num) {
      out.push({ t: 'num', v: parseFloat(num[0]) });
      i += num[0].length;
      continue;
    }
    const word = /^[a-zπ][a-z0-9]*/.exec(s.slice(i));
    if (word) {
      const w = word[0];
      if (FUNCS[w]) out.push({ t: 'fn', v: w });
      else if (w in CONSTS) out.push({ t: 'num', v: CONSTS[w] });
      else return null;
      i += w.length;
      continue;
    }
    if ('+-*/%^'.includes(c)) out.push({ t: 'op', v: c });
    else if (c === '(') out.push({ t: 'lp' });
    else if (c === ')') out.push({ t: 'rp' });
    else if (c === ',') out.push({ t: 'comma' });
    else return null;
    i++;
  }
  return out;
}

/** Evaluate an expression. Returns null when it isn't valid maths. */
export function evaluate(src: string): number | null {
  const toks = tokenize(src);
  if (!toks || !toks.length) return null;
  const output: (number | string)[] = [];
  const ops: (Tok & { argc?: number })[] = [];
  const argc: number[] = [];
  let prev: Tok | null = null;
  for (const tok of toks) {
    if (tok.t === 'num') output.push(tok.v);
    else if (tok.t === 'fn') {
      ops.push(tok);
    } else if (tok.t === 'comma') {
      while (ops.length && ops[ops.length - 1].t !== 'lp') output.push(opName(ops.pop()!));
      if (!argc.length) return null;
      argc[argc.length - 1]++;
    } else if (tok.t === 'op') {
      const unary = tok.v === '-' && (!prev || prev.t === 'op' || prev.t === 'lp' || prev.t === 'comma');
      const unaryPlus = tok.v === '+' && (!prev || prev.t === 'op' || prev.t === 'lp' || prev.t === 'comma');
      if (unaryPlus) {
        prev = tok;
        continue;
      }
      const name = unary ? 'neg' : tok.v;
      // A prefix operator never pops anything off the stack.
      while (!unary && ops.length) {
        const top = ops[ops.length - 1];
        if (top.t !== 'op' && top.t !== 'fn') break;
        const tn = top.t === 'fn' ? 'fn' : top.v;
        if (tn === 'fn') {
          output.push(opName(ops.pop()!));
          continue;
        }
        const p1 = PREC[name];
        const p2 = PREC[tn];
        if (p2 > p1 || (p2 === p1 && !RIGHT.has(name))) output.push(opName(ops.pop()!));
        else break;
      }
      ops.push({ t: 'op', v: name });
    } else if (tok.t === 'lp') {
      ops.push(tok);
      argc.push(1);
    } else if (tok.t === 'rp') {
      while (ops.length && ops[ops.length - 1].t !== 'lp') output.push(opName(ops.pop()!));
      if (!ops.length) return null;
      ops.pop();
      const n = argc.pop() ?? 1;
      if (ops.length && ops[ops.length - 1].t === 'fn') {
        const fn = ops.pop() as { t: 'fn'; v: string };
        output.push(`fn:${fn.v}:${n}`);
      }
    }
    prev = tok;
  }
  while (ops.length) {
    const op = ops.pop()!;
    if (op.t === 'lp') return null;
    output.push(opName(op));
  }
  const stack: number[] = [];
  for (const item of output) {
    if (typeof item === 'number') {
      stack.push(item);
      continue;
    }
    if (item.startsWith('fn:')) {
      const [, name, n] = item.split(':');
      const args = stack.splice(stack.length - Number(n), Number(n));
      if (args.length !== Number(n)) return null;
      stack.push(FUNCS[name](...args));
      continue;
    }
    if (item === 'neg') {
      if (!stack.length) return null;
      stack.push(-stack.pop()!);
      continue;
    }
    const b = stack.pop();
    const a = stack.pop();
    if (a === undefined || b === undefined) return null;
    switch (item) {
      case '+':
        stack.push(a + b);
        break;
      case '-':
        stack.push(a - b);
        break;
      case '*':
        stack.push(a * b);
        break;
      case '/':
        stack.push(a / b);
        break;
      case '%':
        stack.push(a % b);
        break;
      case '^':
        stack.push(a ** b);
        break;
      default:
        return null;
    }
  }
  if (stack.length !== 1 || !Number.isFinite(stack[0])) return null;
  return stack[0];
}

function opName(t: Tok): string {
  if (t.t === 'op') return t.v;
  if (t.t === 'fn') return `fn:${t.v}:1`;
  return '?';
}

/** Is this worth showing as a calculation (and not just a number)? */
export function looksLikeMath(src: string): boolean {
  return /[\d)]\s*[-+*/×÷^%]\s*[\d(.a-z]|^\s*(sqrt|sin|cos|tan|log|ln|abs|round)\s*\(/i.test(src);
}

export function formatNumber(n: number, maxDigits = 10): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return n.toLocaleString('en-US');
  if (Math.abs(n) >= 1e15 || (Math.abs(n) < 1e-6 && n !== 0)) return n.toExponential(6).replace(/\.?0+e/, 'e');
  return parseFloat(n.toPrecision(maxDigits)).toLocaleString('en-US', { maximumFractionDigits: 10 });
}

// ---------- unit conversion ----------

interface Unit {
  cat: string;
  f: number;
  name: string;
}

const U: Record<string, Unit> = {};
function def(cat: string, f: number, name: string, ...aliases: string[]) {
  for (const a of aliases) U[a] = { cat, f, name };
}
def('length', 0.001, 'mm', 'mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres');
def('length', 0.01, 'cm', 'cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres');
def('length', 1, 'm', 'm', 'meter', 'meters', 'metre', 'metres');
def('length', 1000, 'km', 'km', 'kilometer', 'kilometers', 'kilometre', 'kilometres');
def('length', 0.0254, 'in', 'in', 'inch', 'inches', '"');
def('length', 0.3048, 'ft', 'ft', 'foot', 'feet', "'");
def('length', 0.9144, 'yd', 'yd', 'yard', 'yards');
def('length', 1609.344, 'mi', 'mi', 'mile', 'miles');
def('mass', 0.001, 'g', 'g', 'gram', 'grams');
def('mass', 1, 'kg', 'kg', 'kilogram', 'kilograms', 'kilo', 'kilos');
def('mass', 0.028349523125, 'oz', 'oz', 'ounce', 'ounces');
def('mass', 0.45359237, 'lb', 'lb', 'lbs', 'pound', 'pounds');
def('mass', 1000, 't', 'tonne', 'tonnes');
def('time', 1, 's', 's', 'sec', 'secs', 'second', 'seconds');
def('time', 60, 'min', 'min', 'mins', 'minute', 'minutes');
def('time', 3600, 'h', 'h', 'hr', 'hrs', 'hour', 'hours');
def('time', 86400, 'days', 'day', 'days', 'd');
def('time', 604800, 'weeks', 'week', 'weeks', 'wk');
def('data', 1, 'B', 'b', 'byte', 'bytes');
def('data', 1e3, 'KB', 'kb', 'kilobyte', 'kilobytes');
def('data', 1e6, 'MB', 'mb', 'megabyte', 'megabytes');
def('data', 1e9, 'GB', 'gb', 'gigabyte', 'gigabytes');
def('data', 1e12, 'TB', 'tb', 'terabyte', 'terabytes');
def('data', 1024, 'KiB', 'kib');
def('data', 1024 ** 2, 'MiB', 'mib');
def('data', 1024 ** 3, 'GiB', 'gib');
def('data', 1024 ** 4, 'TiB', 'tib');
def('volume', 0.001, 'ml', 'ml', 'milliliter', 'milliliters');
def('volume', 1, 'l', 'l', 'liter', 'liters', 'litre', 'litres');
def('volume', 3.785411784, 'gal', 'gal', 'gallon', 'gallons');
def('volume', 0.2365882365, 'cups', 'cup', 'cups');
def('speed', 1, 'm/s', 'm/s', 'mps');
def('speed', 1 / 3.6, 'km/h', 'km/h', 'kph', 'kmh');
def('speed', 0.44704, 'mph', 'mph');
def('temp', 1, '°C', 'c', '°c', 'celsius');
def('temp', 1, '°F', 'f', '°f', 'fahrenheit');
def('temp', 1, 'K', 'k', 'kelvin');

function toC(v: number, u: string) {
  return u === '°C' ? v : u === '°F' ? ((v - 32) * 5) / 9 : v - 273.15;
}
function fromC(v: number, u: string) {
  return u === '°C' ? v : u === '°F' ? (v * 9) / 5 + 32 : v + 273.15;
}

export interface Conversion {
  value: number;
  from: string;
  to: string;
  result: number;
}

/** "2 km to m", "72 f in c", "3.5gib to mib" */
export function convert(src: string): Conversion | null {
  const m = /^\s*(-?[\d.,]+)\s*([a-z°'"/]+)\s+(?:to|in|as|into)\s+([a-z°/]+)\s*$/i.exec(src);
  if (!m) return null;
  const value = parseFloat(m[1].replace(/,/g, ''));
  const a = U[m[2].toLowerCase()];
  const b = U[m[3].toLowerCase()];
  if (!a || !b || Number.isNaN(value) || a.cat !== b.cat) return null;
  const result = a.cat === 'temp' ? fromC(toC(value, a.name), b.name) : (value * a.f) / b.f;
  return { value, from: a.name, to: b.name, result };
}
