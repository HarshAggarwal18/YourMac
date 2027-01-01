import { evaluate, formatNumber } from '../../system/calc';
import { fs, formatSize, paths, type FsEntry } from '../../system/fs';
import { native } from '../../system/native';
import { sys } from '../../system/store';
import { copyText, readText } from '../../system/surface';
import { APPS } from '../registry';

export interface ShellCtx {
  cwd: string;
  setCwd(p: string): void;
  env: Record<string, string>;
  history: string[];
  cols: number;
  clear(): void;
  exit(): void;
}

interface Result {
  out?: string;
  err?: string;
  code?: number;
}

type Cmd = (args: string[], io: { stdin: string; ctx: ShellCtx }) => Promise<Result> | Result;

// ------------------------------------------------------------------ parsing

type Token = { t: 'word'; v: string; quoted: boolean } | { t: 'op'; v: '|' | '>' | '>>' | '&&' | ';' | '||' };

export function tokenize(line: string, env: Record<string, string>): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    if (c === '#') break;
    const two = line.slice(i, i + 2);
    if (two === '>>' || two === '&&' || two === '||') {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if (c === '|' || c === '>' || c === ';') {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    let word = '';
    let quoted = false;
    while (i < line.length && !' \t|>;'.includes(line[i]) && line.slice(i, i + 2) !== '&&') {
      const ch = line[i];
      if (ch === "'") {
        quoted = true;
        const end = line.indexOf("'", i + 1);
        word += line.slice(i + 1, end < 0 ? undefined : end);
        i = end < 0 ? line.length : end + 1;
      } else if (ch === '"') {
        quoted = true;
        let j = i + 1;
        while (j < line.length && line[j] !== '"') {
          if (line[j] === '\\' && j + 1 < line.length) {
            word += line[j + 1];
            j += 2;
          } else if (line[j] === '$') {
            const m = /^\$(\w+|\{\w+\})/.exec(line.slice(j));
            if (m) {
              word += env[m[1].replace(/[{}]/g, '')] ?? '';
              j += m[0].length;
            } else word += line[j++];
          } else word += line[j++];
        }
        i = j + 1;
      } else if (ch === '\\' && i + 1 < line.length) {
        word += line[i + 1];
        i += 2;
      } else if (ch === '$') {
        const m = /^\$(\w+|\{\w+\}|\?)/.exec(line.slice(i));
        if (m) {
          word += env[m[1].replace(/[{}]/g, '')] ?? '';
          i += m[0].length;
        } else word += line[i++];
      } else {
        word += ch;
        i++;
      }
    }
    out.push({ t: 'word', v: word, quoted });
  }
  return out;
}

function globToRegex(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`);
}

async function expandWord(w: Token & { t: 'word' }, ctx: ShellCtx): Promise<string[]> {
  let v = w.v;
  if (!w.quoted && (v === '~' || v.startsWith('~/'))) v = fs.dirs.home + v.slice(1);
  if (w.quoted || !/[*?]/.test(v)) return [v];
  const abs = paths.resolve(ctx.cwd, v, fs.dirs.home);
  const dir = paths.dirname(abs);
  const re = globToRegex(paths.basename(abs));
  const list = await fs.list(dir).catch(() => [] as FsEntry[]);
  const hits = list.filter((e) => re.test(e.name) && !e.name.startsWith('.')).map((e) => (v.startsWith('/') ? e.path : paths.join(paths.dirname(v), e.name).replace(/^\.\//, '')));
  return hits.length ? hits.sort() : [v];
}

// ------------------------------------------------------------------ helpers

const abs = (ctx: ShellCtx, p: string) => paths.resolve(ctx.cwd, p, fs.dirs.home);
const errOf = (e: unknown) => String((e as Error)?.message ?? e).replace(/^\w+: /, '');

function flags(args: string[]): { f: Set<string>; rest: string[] } {
  const f = new Set<string>();
  const rest: string[] = [];
  let done = false;
  for (const a of args) {
    if (!done && a === '--') done = true;
    else if (!done && a.startsWith('-') && a.length > 1 && !/^-\d/.test(a)) for (const ch of a.slice(1)) f.add(ch);
    else rest.push(a);
  }
  return { f, rest };
}

function columns(names: string[], width: number): string {
  if (!names.length) return '';
  const colW = Math.max(...names.map((n) => n.length)) + 2;
  const perRow = Math.max(1, Math.floor(width / colW));
  const rows = Math.ceil(names.length / perRow);
  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < perRow; c++) {
      const n = names[c * rows + r];
      if (n !== undefined) line += n.padEnd(colW);
    }
    lines.push(line.trimEnd());
  }
  return lines.join('\n');
}

function lsDate(ms: number): string {
  const d = new Date(ms || Date.now());
  const mon = d.toLocaleString('en-US', { month: 'short' });
  const recent = Date.now() - d.getTime() < 182 * 86400000;
  const tail = recent ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ` ${d.getFullYear()}`;
  return `${mon} ${String(d.getDate()).padStart(2)} ${tail}`;
}

const text = (s: string) => (s.endsWith('\n') || !s ? s : s + '\n');

// ------------------------------------------------------------------ commands

const startedAt = Date.now();

export const COMMANDS: Record<string, Cmd> = {
  help: () => ({
    out: text(
      [
        'YourMac Terminal — a zsh-style shell for the YourMac filesystem.',
        '',
        'Files      ls [-la]  cd  pwd  cat  head  tail  touch  mkdir [-p]  cp [-r]  mv  rm [-r]  find  tree  open',
        'Text       echo  grep [-in]  wc [-lwc]  sort [-r]  uniq  pbcopy  pbpaste',
        'System     whoami  hostname  date  cal  uname [-a]  uptime  sw_vers  df  neofetch  history  env  export  which',
        'Other      say  calc  clear  exit  help',
        '',
        'Pipes (|), redirection (> and >>), && , ; , globs (*.txt) and ~ work.',
        'rm moves items to the Trash, so nothing is lost by accident.',
        native ? 'Other commands run in the host shell (PowerShell on Windows); start a line with ! to always send it there.' : 'Run the desktop build to reach a real Windows shell.',
      ].join('\n'),
    ),
  }),

  pwd: (_a, { ctx }) => ({ out: ctx.cwd + '\n' }),

  cd: async (args, { ctx }) => {
    const target = args[0] === undefined ? fs.dirs.home : args[0] === '-' ? (ctx.env.OLDPWD ?? ctx.cwd) : abs(ctx, args[0]);
    const st = await fs.stat(target).catch(() => null);
    if (!st) return { err: `cd: no such file or directory: ${args[0]}\n`, code: 1 };
    if (st.kind !== 'dir') return { err: `cd: not a directory: ${args[0]}\n`, code: 1 };
    ctx.env.OLDPWD = ctx.cwd;
    ctx.setCwd(target);
    return {};
  },

  ls: async (args, { ctx }) => {
    const { f, rest } = flags(args);
    const targets = rest.length ? rest : ['.'];
    const chunks: string[] = [];
    let err = '';
    for (const t of targets) {
      const p = abs(ctx, t);
      const st = await fs.stat(p).catch(() => null);
      if (!st) {
        err += `ls: ${t}: No such file or directory\n`;
        continue;
      }
      let list = st.kind === 'dir' ? await fs.list(p).catch(() => [] as FsEntry[]) : [st];
      if (!f.has('a') && !f.has('A')) list = list.filter((e) => !e.name.startsWith('.'));
      list.sort((a, b) => (f.has('t') ? b.mtime - a.mtime : f.has('S') ? b.size - a.size : a.name.localeCompare(b.name)));
      if (f.has('r')) list.reverse();
      const mark = (e: FsEntry) => (f.has('F') && e.kind === 'dir' ? '/' : '');
      const color = (e: FsEntry, s: string) => (f.has('G') && e.kind === 'dir' ? `\x1b[34m${s}\x1b[0m` : s);
      let body: string;
      if (f.has('l')) {
        const user = ctx.env.USER;
        body = [
          `total ${list.length}`,
          ...list.map((e) => {
            const perms = e.kind === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--';
            const size = f.has('h') ? formatSize(e.size).replace(' ', '') : String(e.kind === 'dir' ? 64 : e.size);
            return `${perms}  1 ${user}  staff  ${size.padStart(8)} ${lsDate(e.mtime)} ${color(e, e.name)}${mark(e)}`;
          }),
        ].join('\n');
      } else if (f.has('1')) body = list.map((e) => color(e, e.name) + mark(e)).join('\n');
      else {
        // Pad on the plain names, then colour.
        const names = list.map((e) => e.name + mark(e));
        body = columns(names, ctx.cols);
        if (f.has('G')) for (const e of list.filter((x) => x.kind === 'dir')) body = body.replace(new RegExp(`(^|\\s)(${e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=\\s|$)`, 'm'), `$1\x1b[34m$2\x1b[0m`);
      }
      chunks.push((targets.length > 1 && st.kind === 'dir' ? `${t}:\n` : '') + body);
    }
    return { out: text(chunks.filter(Boolean).join('\n\n')), err, code: err ? 1 : 0 };
  },

  cat: async (args, { stdin, ctx }) => {
    if (!args.length) return { out: stdin };
    let out = '';
    let err = '';
    for (const a of flags(args).rest) {
      try {
        out += await fs.readText(abs(ctx, a));
      } catch (e) {
        err += `cat: ${a}: ${errOf(e)}\n`;
      }
    }
    return { out, err, code: err ? 1 : 0 };
  },

  head: async (args, io) => headTail(args, io, true),
  tail: async (args, io) => headTail(args, io, false),

  echo: (args) => {
    const n = args[0] === '-n';
    const s = (n ? args.slice(1) : args).join(' ');
    return { out: n ? s : s + '\n' };
  },

  touch: async (args, { ctx }) => {
    let err = '';
    for (const a of args) {
      const p = abs(ctx, a);
      const st = await fs.stat(p).catch(() => null);
      try {
        if (!st) await fs.writeText(p, '');
        else if (st.kind === 'file') await fs.writeText(p, await fs.readText(p));
      } catch (e) {
        err += `touch: ${a}: ${errOf(e)}\n`;
      }
    }
    return { err, code: err ? 1 : 0 };
  },

  mkdir: async (args, { ctx }) => {
    const { f, rest } = flags(args);
    let err = '';
    for (const a of rest) {
      const p = abs(ctx, a);
      try {
        if (f.has('p')) {
          const parts = p.split('/').filter(Boolean);
          let cur = '';
          for (const part of parts) {
            cur += '/' + part;
            if (!(await fs.stat(cur).catch(() => null))) await fs.mkdir(cur);
          }
        } else {
          if (await fs.stat(p).catch(() => null)) throw new Error('File exists');
          await fs.mkdir(p);
        }
      } catch (e) {
        err += `mkdir: ${a}: ${errOf(e)}\n`;
      }
    }
    return { err, code: err ? 1 : 0 };
  },

  rmdir: async (args, { ctx }) => {
    let err = '';
    for (const a of args) {
      const p = abs(ctx, a);
      const kids = await fs.list(p).catch(() => null);
      if (!kids) err += `rmdir: ${a}: No such file or directory\n`;
      else if (kids.length) err += `rmdir: ${a}: Directory not empty\n`;
      else await fs.trash(p).catch((e) => (err += `rmdir: ${a}: ${errOf(e)}\n`));
    }
    return { err, code: err ? 1 : 0 };
  },

  rm: async (args, { ctx }) => {
    const { f, rest } = flags(args);
    let err = '';
    for (const a of rest) {
      const p = abs(ctx, a);
      const st = await fs.stat(p).catch(() => null);
      if (!st) {
        if (!f.has('f')) err += `rm: ${a}: No such file or directory\n`;
        continue;
      }
      if (st.kind === 'dir' && !f.has('r') && !f.has('R')) {
        err += `rm: ${a}: is a directory\n`;
        continue;
      }
      await fs.trash(p).catch((e) => (err += `rm: ${a}: ${errOf(e)}\n`));
    }
    return { err, code: err ? 1 : 0 };
  },

  mv: async (args, { ctx }) => copyOrMove(args, ctx, 'mv'),
  cp: async (args, { ctx }) => copyOrMove(args, ctx, 'cp'),

  open: async (args, { ctx }) => {
    const { f, rest } = flags(args);
    if (f.has('a')) {
      const name = rest.shift() ?? '';
      const app = APPS.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.id === name.toLowerCase());
      if (!app) return { err: `Unable to find application named '${name}'\n`, code: 1 };
      if (rest.length) rest.forEach((r) => sys().launch(app.id, { path: abs(ctx, r) }));
      else sys().launch(app.id);
      return {};
    }
    if (!rest.length) return { err: 'Usage: open [-a application] file ...\n', code: 1 };
    const { openEntry } = await import('../../shell/open');
    let err = '';
    for (const r of rest) {
      if (/^https?:\/\//.test(r)) {
        sys().launch('browser', { url: r });
        continue;
      }
      const st = await fs.stat(abs(ctx, r)).catch(() => null);
      if (!st) err += `The file ${abs(ctx, r)} does not exist.\n`;
      else openEntry(st);
    }
    return { err, code: err ? 1 : 0 };
  },

  grep: async (args, { stdin, ctx }) => {
    const { f, rest } = flags(args);
    const pattern = rest.shift();
    if (pattern === undefined) return { err: 'usage: grep [-icnv] pattern [file ...]\n', code: 2 };
    let re: RegExp;
    try {
      re = new RegExp(pattern, f.has('i') ? 'i' : '');
    } catch {
      return { err: `grep: invalid pattern: ${pattern}\n`, code: 2 };
    }
    const sources: [string, string][] = rest.length ? await Promise.all(rest.map(async (r) => [r, await fs.readText(abs(ctx, r)).catch(() => '')] as [string, string])) : [['', stdin]];
    const out: string[] = [];
    let count = 0;
    for (const [name, body] of sources) {
      body.split('\n').forEach((line, i) => {
        if (re.test(line) !== f.has('v') && line !== '') {
          count++;
          if (!f.has('c')) out.push(`${sources.length > 1 ? name + ':' : ''}${f.has('n') ? i + 1 + ':' : ''}${line}`);
        }
      });
    }
    if (f.has('c')) return { out: count + '\n' };
    return { out: text(out.join('\n')), code: out.length ? 0 : 1 };
  },

  wc: async (args, { stdin, ctx }) => {
    const { f, rest } = flags(args);
    const body = rest.length ? await fs.readText(abs(ctx, rest[0])).catch(() => '') : stdin;
    const l = body ? body.split('\n').length - (body.endsWith('\n') ? 1 : 0) : 0;
    const w = body.split(/\s+/).filter(Boolean).length;
    const c = new TextEncoder().encode(body).length;
    const pick = f.size ? [f.has('l') && l, f.has('w') && w, f.has('c') && c].filter((x) => x !== false) : [l, w, c];
    return { out: pick.map((n) => String(n).padStart(8)).join('') + (rest[0] ? ` ${rest[0]}` : '') + '\n' };
  },

  sort: (args, { stdin }) => {
    const { f } = flags(args);
    const lines = stdin.split('\n').filter((x, i, a) => x !== '' || i < a.length - 1);
    lines.sort(f.has('n') ? (a, b) => parseFloat(a) - parseFloat(b) : (a, b) => a.localeCompare(b));
    if (f.has('r')) lines.reverse();
    return { out: text(lines.join('\n')) };
  },

  uniq: (_a, { stdin }) => ({ out: text(stdin.split('\n').filter((x, i, a) => x !== a[i - 1] && x !== '').join('\n')) }),

  find: async (args, { ctx }) => {
    const start = args[0] && !args[0].startsWith('-') ? abs(ctx, args[0]) : ctx.cwd;
    const ni = args.indexOf('-name');
    const re = ni >= 0 && args[ni + 1] ? globToRegex(args[ni + 1]) : null;
    const out: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 12 || out.length > 2000) return;
      for (const e of await fs.list(dir).catch(() => [] as FsEntry[])) {
        if (e.app) continue;
        if (!re || re.test(e.name)) out.push(e.path);
        if (e.kind === 'dir') await walk(e.path, depth + 1);
      }
    };
    if (!re || re.test(paths.basename(start))) out.push(start);
    await walk(start, 0);
    const base = args[0] && !args[0].startsWith('-') ? args[0] : '.';
    return { out: text(out.map((p) => (base.startsWith('/') ? p : p.replace(start, base))).join('\n')) };
  },

  tree: async (args, { ctx }) => {
    const root = abs(ctx, args[0] ?? '.');
    const lines = [args[0] ?? '.'];
    let dirs = 0;
    let files = 0;
    const walk = async (dir: string, prefix: string, depth: number) => {
      if (depth > 6) return;
      const list = (await fs.list(dir).catch(() => [] as FsEntry[])).filter((e) => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const last = i === list.length - 1;
        lines.push(`${prefix}${last ? '└── ' : '├── '}${e.name}`);
        if (e.kind === 'dir' && !e.app) {
          dirs++;
          await walk(e.path, prefix + (last ? '    ' : '│   '), depth + 1);
        } else files++;
      }
    };
    await walk(root, '', 0);
    lines.push('', `${dirs} director${dirs === 1 ? 'y' : 'ies'}, ${files} file${files === 1 ? '' : 's'}`);
    return { out: text(lines.join('\n')) };
  },

  df: async (args) => {
    const vols = await fs.volumes();
    const h = flags(args).f.has('h');
    const fmt = (n?: number) => (n === undefined ? '-' : h ? formatSize(n).replace(' ', '') : String(Math.round(n / 512)));
    return {
      out: text(
        [
          `Filesystem      ${h ? 'Size' : '512-blocks'}   Used  Avail Capacity  Mounted on`,
          ...vols.map((v) => {
            const used = v.total !== undefined && v.free !== undefined ? v.total - v.free : undefined;
            const cap = v.total && used !== undefined ? Math.round((used / v.total) * 100) + '%' : '-';
            return `${v.name.padEnd(15)} ${fmt(v.total).padStart(h ? 4 : 10)} ${fmt(used).padStart(6)} ${fmt(v.free).padStart(6)} ${cap.padStart(8)}  ${v.path}`;
          }),
        ].join('\n'),
      ),
    };
  },

  clear: (_a, { ctx }) => {
    ctx.clear();
    return {};
  },
  history: (_a, { ctx }) => ({ out: text(ctx.history.map((h, i) => `${String(i + 1).padStart(5)}  ${h}`).join('\n')) }),
  whoami: (_a, { ctx }) => ({ out: ctx.env.USER + '\n' }),
  hostname: (_a, { ctx }) => ({ out: ctx.env.HOST + '\n' }),
  date: () => ({ out: new Date().toString().replace(/ \(.+\)$/, '') + '\n' }),
  uptime: () => {
    const m = Math.floor((Date.now() - startedAt) / 60000);
    const t = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return { out: `${t}  up ${m < 60 ? `${m} min${m === 1 ? '' : 's'}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`}, 1 user\n` };
  },
  uname: (args, { ctx }) => ({ out: flags(args).f.has('a') ? `YourMac ${ctx.env.HOST} 1.0.0 ${navigator.platform || 'web'}\n` : 'YourMac\n' }),
  sw_vers: () => ({ out: 'ProductName:\t\tYourMac\nProductVersion:\t\t1.0\nBuildVersion:\t\tweb\n' }),
  env: (_a, { ctx }) => ({ out: text(Object.entries(ctx.env).map(([k, v]) => `${k}=${v}`).join('\n')) }),
  export: (args, { ctx }) => {
    for (const a of args) {
      const m = /^(\w+)=(.*)$/.exec(a);
      if (m) ctx.env[m[1]] = m[2];
    }
    return {};
  },
  which: (args) => ({
    out: text(args.map((a) => (COMMANDS[a] ? `${a}: shell built-in command` : `${a} not found`)).join('\n')),
    code: args.every((a) => COMMANDS[a]) ? 0 : 1,
  }),
  say: (args, { stdin }) => {
    const words = args.join(' ') || stdin;
    if ('speechSynthesis' in window && words.trim()) window.speechSynthesis.speak(new SpeechSynthesisUtterance(words));
    return {};
  },
  pbcopy: async (_a, { stdin }) => {
    await copyText(stdin).catch(() => undefined);
    return {};
  },
  pbpaste: async () => ({ out: await readText().catch(() => '') }),
  calc: (args, { stdin }) => {
    const expr = (args.join(' ') || stdin).trim();
    if (!expr) return { err: 'usage: calc expression\n', code: 1 };
    const v = evaluate(expr);
    return v === null ? { err: `calc: can’t evaluate: ${expr}\n`, code: 1 } : { out: formatNumber(v, 14) + '\n' };
  },
  cal: () => {
    const now = new Date();
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const title = now.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    const lines = [title.padStart(10 + Math.ceil(title.length / 2)), 'Su Mo Tu We Th Fr Sa'];
    let row = '   '.repeat(first.getDay());
    for (let d = 1; d <= days; d++) {
      const cell = d === now.getDate() ? `\x1b[7m${String(d).padStart(2)}\x1b[0m` : String(d).padStart(2);
      row += cell + ' ';
      if ((first.getDay() + d) % 7 === 0) {
        lines.push(row.trimEnd());
        row = '';
      }
    }
    if (row) lines.push(row.trimEnd());
    return { out: text(lines.join('\n')) };
  },
  neofetch: async (_a, { ctx }) => {
    const vols = await fs.volumes().catch(() => []);
    const v = vols[0];
    const info = native ? await native.system.info().catch(() => null) : null;
    const logo = ['        .-.        ', '       /   \\       ', '      /     \\      ', '     |       |     ', '     |       |     ', '      \\     /      ', "       '---'       "];
    const facts = [
      `\x1b[1m${ctx.env.USER}@${ctx.env.HOST}\x1b[0m`,
      '-'.repeat(ctx.env.USER.length + ctx.env.HOST.length + 1),
      `\x1b[1mOS\x1b[0m: YourMac 1.0 (${native ? `on ${info?.platform ?? 'Windows'}` : 'in the browser'})`,
      `\x1b[1mShell\x1b[0m: yoursh (zsh-style)`,
      `\x1b[1mResolution\x1b[0m: ${screen.width}x${screen.height}`,
      `\x1b[1mCPU\x1b[0m: ${info?.cpuModel ?? `${navigator.hardwareConcurrency ?? '?'} logical cores`}`,
      `\x1b[1mMemory\x1b[0m: ${info ? formatSize(info.totalMem) : 'not exposed by the browser'}`,
      `\x1b[1mDisk\x1b[0m: ${v?.total ? `${formatSize(v.total - (v.free ?? 0))} / ${formatSize(v.total)}` : 'unknown'}`,
    ];
    const n = Math.max(logo.length, facts.length);
    const lines = Array.from({ length: n }, (_, i) => `\x1b[35m${logo[i] ?? ' '.repeat(19)}\x1b[0m  ${facts[i] ?? ''}`);
    return { out: text(lines.join('\n')) };
  },
  exit: (_a, { ctx }) => {
    ctx.exit();
    return {};
  },
  sleep: (args) => new Promise<Result>((r) => setTimeout(() => r({}), Math.min(10, parseFloat(args[0] ?? '0') || 0) * 1000)),
  man: (args) => ({ out: `No manual entry for ${args[0] ?? ''}. Try "help".\n`, code: 1 }),
};

async function headTail(args: string[], { stdin, ctx }: { stdin: string; ctx: ShellCtx }, head: boolean): Promise<Result> {
  let n = 10;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-n') n = parseInt(args[++i] ?? '10', 10);
    else if (/^-\d+$/.test(args[i])) n = parseInt(args[i].slice(1), 10);
    else rest.push(args[i]);
  }
  const body = rest.length ? await fs.readText(abs(ctx, rest[0])).catch(() => null) : stdin;
  if (body === null) return { err: `${head ? 'head' : 'tail'}: ${rest[0]}: No such file or directory\n`, code: 1 };
  const lines = body.replace(/\n$/, '').split('\n');
  return { out: text((head ? lines.slice(0, n) : lines.slice(-n)).join('\n')) };
}

async function copyOrMove(args: string[], ctx: ShellCtx, name: 'mv' | 'cp'): Promise<Result> {
  const { f, rest } = flags(args);
  if (rest.length < 2) return { err: `usage: ${name} source ... target\n`, code: 64 };
  const dest = abs(ctx, rest.pop()!);
  const destSt = await fs.stat(dest).catch(() => null);
  let err = '';
  for (const s of rest) {
    const src = abs(ctx, s);
    const st = await fs.stat(src).catch(() => null);
    if (!st) {
      err += `${name}: ${s}: No such file or directory\n`;
      continue;
    }
    if (name === 'cp' && st.kind === 'dir' && !f.has('r') && !f.has('R')) {
      err += `cp: ${s} is a directory (not copied).\n`;
      continue;
    }
    const to = destSt?.kind === 'dir' ? paths.join(dest, paths.basename(src)) : dest;
    try {
      if (name === 'mv') await fs.rename(src, to);
      else await fs.copy(src, to);
    } catch (e) {
      err += `${name}: ${s}: ${errOf(e)}\n`;
    }
  }
  return { err, code: err ? 1 : 0 };
}

// ------------------------------------------------------------------ running

export interface RunIO {
  write(s: string, stream?: 'out' | 'err'): void;
  /** Runs an unknown command natively; resolves with its exit code. */
  runNative?(command: string): Promise<number>;
}

/** Run one input line: pipelines joined by ;, && and ||. */
export async function runLine(line: string, ctx: ShellCtx, io: RunIO): Promise<number> {
  // "!command" always goes to the host shell (PowerShell on Windows).
  if (line.trimStart().startsWith('!')) {
    const cmd = line.trimStart().slice(1).trim();
    if (!io.runNative) {
      io.write('yourmac: host commands need the desktop app\n', 'err');
      return 127;
    }
    return cmd ? io.runNative(cmd) : 0;
  }
  const tokens = tokenize(line, ctx.env);
  // Split into pipelines on ; && ||
  const groups: { tokens: Token[]; join: ';' | '&&' | '||' }[] = [];
  let cur: Token[] = [];
  let join: ';' | '&&' | '||' = ';';
  for (const t of tokens) {
    if (t.t === 'op' && (t.v === ';' || t.v === '&&' || t.v === '||')) {
      groups.push({ tokens: cur, join });
      join = t.v;
      cur = [];
    } else cur.push(t);
  }
  groups.push({ tokens: cur, join });
  let code = 0;
  for (const g of groups) {
    if (!g.tokens.length) continue;
    if (g.join === '&&' && code !== 0) continue;
    if (g.join === '||' && code === 0) continue;
    code = await runPipeline(g.tokens, ctx, io, groups.length === 1 ? line : undefined);
    ctx.env['?'] = String(code);
  }
  return code;
}

async function runPipeline(tokens: Token[], ctx: ShellCtx, io: RunIO, raw?: string): Promise<number> {
  // Redirection applies to the last stage.
  let redirect: { path: string; append: boolean } | null = null;
  const stages: Token[][] = [[]];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.t === 'op' && t.v === '|') stages.push([]);
    else if (t.t === 'op' && (t.v === '>' || t.v === '>>')) {
      const target = tokens[i + 1];
      if (!target || target.t !== 'word') {
        io.write('zsh: parse error near `\\n\'\n', 'err');
        return 1;
      }
      redirect = { path: abs(ctx, target.v), append: t.v === '>>' };
      i++;
    } else stages[stages.length - 1].push(t);
  }
  let stdin = '';
  let code = 0;
  for (let s = 0; s < stages.length; s++) {
    const words: string[] = [];
    for (const t of stages[s]) if (t.t === 'word') words.push(...(await expandWord(t, ctx)));
    const [name, ...args] = words;
    if (!name) continue;
    const cmd = COMMANDS[name];
    if (!cmd) {
      if (io.runNative && stages.length === 1 && !redirect) return io.runNative(raw ?? words.map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(' '));
      io.write(`zsh: command not found: ${name}\n`, 'err');
      return 127;
    }
    let res: Result;
    try {
      res = await cmd(args, { stdin, ctx });
    } catch (e) {
      res = { err: `${name}: ${errOf(e)}\n`, code: 1 };
    }
    if (res.err) io.write(res.err, 'err');
    code = res.code ?? 0;
    stdin = res.out ?? '';
  }
  if (redirect) {
    try {
      const prev = redirect.append ? await fs.readText(redirect.path).catch(() => '') : '';
      await fs.writeText(redirect.path, prev + stdin.replace(/\x1b\[[0-9;]*m/g, ''));
    } catch (e) {
      io.write(`zsh: ${errOf(e)}: ${redirect.path}\n`, 'err');
      return 1;
    }
  } else if (stdin) io.write(stdin);
  return code;
}

/** Tab completion: commands for the first word, paths otherwise. */
export async function complete(line: string, ctx: ShellCtx): Promise<{ line: string; options: string[] }> {
  const m = /(\S*)$/.exec(line)!;
  const word = m[1];
  const before = line.slice(0, line.length - word.length);
  const first = !before.trim() || /[|;&]\s*$/.test(before);
  if (first && !word.includes('/')) {
    const opts = Object.keys(COMMANDS).filter((c) => c.startsWith(word)).sort();
    if (opts.length === 1) return { line: before + opts[0] + ' ', options: [] };
    return { line: before + commonPrefix(opts, word), options: opts };
  }
  const expanded = word.startsWith('~') ? fs.dirs.home + word.slice(1) : word;
  const dirPart = expanded.includes('/') ? expanded.slice(0, expanded.lastIndexOf('/') + 1) : '';
  const stem = expanded.slice(dirPart.length);
  const dir = abs(ctx, dirPart || '.');
  const list = await fs.list(dir).catch(() => [] as FsEntry[]);
  const hits = list.filter((e) => e.name.startsWith(stem) && (stem.startsWith('.') || !e.name.startsWith('.')));
  const shownDir = word.slice(0, word.length - stem.length);
  const esc = (s: string) => s.replace(/([ '"()&;|])/g, '\\$1');
  if (hits.length === 1) {
    const h = hits[0];
    return { line: before + shownDir + esc(h.name) + (h.kind === 'dir' ? '/' : ' '), options: [] };
  }
  const names = hits.map((h) => h.name + (h.kind === 'dir' ? '/' : ''));
  return { line: before + shownDir + esc(commonPrefix(hits.map((h) => h.name), stem)), options: names.sort() };
}

function commonPrefix(list: string[], fallback: string): string {
  if (!list.length) return fallback;
  let p = list[0];
  for (const s of list) while (!s.startsWith(p)) p = p.slice(0, -1);
  return p.length >= fallback.length ? p : fallback;
}
