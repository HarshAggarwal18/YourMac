/** POSIX-style path helpers. All paths inside YourMac use forward slashes. */

export function normalize(p: string): string {
  const abs = p.startsWith('/');
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return (abs ? '/' : '') + parts.join('/') || (abs ? '/' : '.');
}

export function join(...parts: string[]): string {
  return normalize(parts.filter(Boolean).join('/'));
}

export function dirname(p: string): string {
  const n = normalize(p);
  if (n === '/') return '/';
  const i = n.lastIndexOf('/');
  return i <= 0 ? '/' : n.slice(0, i);
}

export function basename(p: string): string {
  const n = normalize(p);
  if (n === '/') return '/';
  return n.slice(n.lastIndexOf('/') + 1);
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
}

export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(0, i) : b;
}

/** Resolve `target` (absolute, relative or ~) from `cwd`. */
export function resolve(cwd: string, target: string, home: string): string {
  if (!target || target === '~') return home;
  if (target.startsWith('~/')) return join(home, target.slice(2));
  if (target.startsWith('/')) return normalize(target);
  return join(cwd, target);
}

export function isInside(child: string, parent: string): boolean {
  const c = normalize(child);
  const p = normalize(parent);
  return c === p || c.startsWith(p === '/' ? '/' : p + '/');
}

/** "Untitled folder", "Untitled folder 2", ... avoiding names in `taken`. */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  if (!set.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}${ext}`;
    if (!set.has(candidate)) return candidate;
  }
}

const INVALID = /[/\\:*?"<>|\u0000-\u001f]/;
export function validName(name: string): string | null {
  const n = name.trim();
  if (!n) return 'A name is required.';
  if (n === '.' || n === '..') return 'That name is reserved.';
  if (INVALID.test(n)) return 'Names can’t contain / \\ : * ? " < > |';
  if (n.length > 255) return 'That name is too long.';
  return null;
}
