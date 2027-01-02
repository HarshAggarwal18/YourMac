import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { analyzeRgba } from '../../electron/icon-raster.mjs';
import { bestEntry, globToRegExp, iconSource, matchInput, resolveIcon, type ResolveContext } from '../../src/icons/custom/resolve';
import { builtinSubject, fromEntry, primaryKey, subjectKeys, type IconSubject } from '../../src/icons/custom/subject';
import type { IconPackInfo, IconsSnapshot, PackEntry } from '../../src/icons/custom/types';
import { customIconUrl, isIconHash, isPackId, packIconUrl } from '../../src/icons/custom/urls';

const { analyzeAlpha, ALPHA_VISIBLE, CORNER, CORNER_OPAQUE } = createRequire(import.meta.url)('../../electron/iconmeta.cjs');

/** A sha1-shaped hash from one hex digit. */
const H = (c: string) => c.repeat(40);
const M = 's=512x512&box=32,32,448,448&oc=0';

const chrome: IconSubject = {
  kind: 'windows',
  name: 'Google Chrome',
  aumid: 'Chrome',
  exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  target: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Google Chrome.lnk',
};

const entry = (match: PackEntry['match'], h: string, extra: Partial<PackEntry> = {}): PackEntry => ({ match, icon: { h: H(h), m: M }, file: `${h}.png`, ...extra });

const pack = (id: string, entries: PackEntry[], extra: Partial<IconPackInfo> = {}): IconPackInfo => ({ id, name: id, looks: 'keep', enabled: true, importedAt: 0, entries, ...extra });

const snap = (packs: IconPackInfo[], overrides: IconsSnapshot['overrides'] = {}): IconsSnapshot => ({ version: 1, overrides, packs });

const ctx: ResolveContext = { look: 'default', followLook: false };

describe('icon URLs are built only from hashes and pack ids', () => {
  it('builds yourmac-file URLs for valid input', () => {
    expect(customIconUrl(H('a'))).toBe(`yourmac-file://custom-icon/${H('a')}.png`);
    expect(customIconUrl(H('a'), M)).toBe(`yourmac-file://custom-icon/${H('a')}.png?${M}`);
    expect(packIconUrl('soft-glass-1a2b3c', H('b'))).toBe(`yourmac-file://pack-icon/soft-glass-1a2b3c/${H('b')}.png`);
  });

  it('refuses anything that is not a hash or an id', () => {
    for (const bad of ['https://example.com/x.png', `${H('a')}/../x`, H('A'), H('a').slice(1), '', 'a'.repeat(41), `${H('a')}.png`]) {
      expect(customIconUrl(bad)).toBeNull();
      expect(packIconUrl('good-pack', bad)).toBeNull();
    }
    for (const bad of ['../etc', 'Pack', 'a/b', '-a', 'a-', 'a'.repeat(49), 'evil.com', '']) expect(packIconUrl(bad, H('a'))).toBeNull();
    expect(isIconHash(H('f'))).toBe(true);
    expect(isPackId('my-pack-000000')).toBe(true);
  });

  it('drops meta that is not the strict query form', () => {
    expect(customIconUrl(H('a'), 'x=1#frag')).toBe(`yourmac-file://custom-icon/${H('a')}.png`);
    expect(customIconUrl(H('a'), `${M}&u=https://e.com`)).toBe(`yourmac-file://custom-icon/${H('a')}.png`);
  });

  it('never resolves a snapshot value into any other URL', () => {
    const hostile = snap([pack('p', [{ match: { name: ['google chrome'] }, icon: { h: 'https://evil.example/x', m: '' }, file: 'x.png' }])], {
      'name:notes': { h: 'javascript:alert(1)', m: M, at: 0 },
    });
    expect(resolveIcon(chrome, hostile, ctx)).toBeNull();
    expect(resolveIcon({ kind: 'windows', name: 'Notes' }, hostile, ctx)).toBeNull();
    const bad = snap([pack('../../x', [entry({ name: ['google chrome'] }, 'a')])]);
    expect(resolveIcon(chrome, bad, ctx)).toBeNull();
  });
});

describe('which keys an app has', () => {
  it('uses aumid, then program, then name', () => {
    expect(subjectKeys(chrome)).toEqual(['aumid:chrome', 'exe:c:\\program files\\google\\chrome\\application\\chrome.exe', 'name:google chrome']);
    expect(primaryKey(builtinSubject('finder'))).toBe('app:finder');
  });

  it('never keys web apps or Store app frames by program', () => {
    expect(subjectKeys({ kind: 'windows', name: 'YouTube', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', web: true })).toEqual(['name:youtube']);
    expect(subjectKeys({ kind: 'windows', name: 'Calculator', exe: 'C:\\Windows\\System32\\ApplicationFrameHost.exe' })).toEqual(['name:calculator']);
    expect(matchInput({ kind: 'windows', name: 'YouTube', exe: 'C:\\x\\chrome.exe', web: true }, {}).exe).toBeUndefined();
  });

  it('finds the installed app behind a desktop shortcut', () => {
    const apps = [{ name: 'Google Chrome', target: chrome.kind === 'windows' ? chrome.target! : '', aumid: 'Chrome', exe: 'C:\\x\\chrome.exe', kind: 'desktop' as const }];
    const s = fromEntry({ name: 'Google Chrome.lnk', external: apps[0].target } as never, apps as never);
    expect(s).toMatchObject({ kind: 'windows', aumid: 'Chrome' });
    expect(fromEntry({ name: 'Notes', app: 'notes' } as never, [])).toEqual(builtinSubject('notes'));
  });
});

describe('which icon an app shows', () => {
  const custom = { h: H('c'), m: M, at: 1 };

  it('shows your own icon first, by the first key that has one', () => {
    const s = snap([pack('p', [entry({ name: ['google chrome'] }, 'e')])], { 'name:google chrome': custom });
    expect(resolveIcon(chrome, s, ctx)).toMatchObject({ origin: 'custom', src: `yourmac-file://custom-icon/${H('c')}.png?${M}` });
    const both = snap([], { 'name:google chrome': custom, 'aumid:chrome': { h: H('d'), m: M, at: 2 } });
    expect(resolveIcon(chrome, both, ctx)?.src).toContain(H('d'));
  });

  it('"Use Default Icon" hides pack icons', () => {
    const s = snap([pack('p', [entry({ name: ['google chrome'] }, 'e')])], { 'aumid:chrome': { default: true, at: 1 } });
    expect(resolveIcon(chrome, s, ctx)).toBeNull();
    expect(iconSource(chrome, s, ctx)).toEqual({ kind: 'forced-default', packName: 'p' });
    expect(iconSource(chrome, snap([pack('p', [entry({ name: ['google chrome'] }, 'e')])]), ctx)).toEqual({ kind: 'pack', packId: 'p', packName: 'p' });
    expect(iconSource(chrome, snap([]), ctx)).toEqual({ kind: 'default' });
  });

  it('takes the first enabled pack, top to bottom', () => {
    const a = pack('a', [entry({ name: ['google chrome'] }, 'a')]);
    const b = pack('b', [entry({ aumid: ['chrome'] }, 'b')]);
    // The pack order wins over how well the entry matches.
    expect(resolveIcon(chrome, snap([a, b]), ctx)?.packId).toBe('a');
    expect(resolveIcon(chrome, snap([b, a]), ctx)?.packId).toBe('b');
    expect(resolveIcon(chrome, snap([{ ...a, enabled: false }, b]), ctx)?.packId).toBe('b');
    // The Settings preview looks at one pack even when it is off.
    expect(resolveIcon(chrome, snap([a, { ...b, enabled: false }]), { ...ctx, onlyPack: 'b' })?.packId).toBe('b');
  });

  it('ranks matches inside a pack: aumid, app, program, name; exact before patterns', () => {
    const p = pack('p', [entry({ name: ['google chrome'] }, '1'), entry({ name: ['google*'] }, '2'), entry({ exe: ['chr*.exe'] }, '3'), entry({ exe: ['chrome.exe'] }, '4'), entry({ aumid: ['chr*'] }, '5'), entry({ aumid: ['chrome'] }, '6')]);
    const input = matchInput(chrome, {});
    expect(bestEntry(p, input)?.file).toBe('6.png');
    expect(bestEntry({ ...p, entries: p.entries.slice(0, 5) }, input)?.file).toBe('5.png');
    expect(bestEntry({ ...p, entries: p.entries.slice(0, 4) }, input)?.file).toBe('4.png');
    expect(bestEntry({ ...p, entries: p.entries.slice(0, 3) }, input)?.file).toBe('3.png');
    expect(bestEntry({ ...p, entries: p.entries.slice(0, 2) }, input)?.file).toBe('1.png');
    expect(bestEntry({ ...p, entries: p.entries.slice(1, 2) }, input)?.file).toBe('2.png');
  });

  it('gives ties to the entry listed first', () => {
    const p = pack('p', [entry({ name: ['google chrome'] }, '1'), entry({ name: ['Google  Chrome'] }, '2')]);
    expect(bestEntry(p, matchInput(chrome, {}))?.file).toBe('1.png');
  });

  it('treats file-name entries literally', () => {
    const p = pack('p', [entry({ name: ['*'] }, 'star', { literal: true })]);
    expect(bestEntry(p, matchInput(chrome, {}))).toBeUndefined();
    expect(bestEntry(p, { names: ['*'], appIds: [] })?.file).toBe('star.png');
    expect(globToRegExp('Micro?oft*').test('microsoft edge')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
  });

  it('themes the Windows app that stands in for a YourMac app', () => {
    const explorer: IconSubject = { kind: 'windows', name: 'File Explorer', target: 'shell:explorer' };
    const p = pack('p', [entry({ app: ['finder'] }, 'f')]);
    expect(resolveIcon(explorer, snap([p]), ctx)).toBeNull();
    expect(resolveIcon(explorer, snap([p]), { ...ctx, roleIds: (t) => (t === 'shell:explorer' ? ['finder'] : []) })?.packId).toBe('p');
    // A YourMac app is matched by its id and its display name.
    const byName = pack('n', [entry({ name: ['system settings'] }, '9')]);
    expect(resolveIcon(builtinSubject('settings'), snap([byName]), { ...ctx, builtinName: () => 'System Settings' })?.packId).toBe('n');
  });

  it('uses a variant for the current look and never recolours it', () => {
    const p = pack('p', [entry({ name: ['google chrome'] }, 'a', { variants: { dark: { h: H('d'), m: M } } })], { looks: 'follow' });
    expect(resolveIcon(chrome, snap([p]), { ...ctx, look: 'dark' })).toMatchObject({ src: expect.stringContaining(H('d')), follow: false });
    expect(resolveIcon(chrome, snap([p]), { ...ctx, look: 'clear' })).toMatchObject({ src: expect.stringContaining(H('a')), follow: true });
    expect(resolveIcon(chrome, snap([{ ...p, looks: 'keep' }]), { ...ctx, look: 'clear' })?.follow).toBe(false);
  });
});

describe('the converter measures pictures like the helper does', () => {
  it('analyzeRgba gives the same answer as iconmeta analyzeAlpha', () => {
    const size = 64;
    const cases: { x: number; y: number; w: number; h: number; a: number }[] = [
      { x: 10, y: 12, w: 30, h: 20, a: 255 },
      { x: 0, y: 0, w: 64, h: 64, a: 250 },
      { x: 0, y: 0, w: 64, h: 64, a: 10 },
      { x: 5, y: 5, w: 1, h: 1, a: 200 },
    ];
    for (const c of cases) {
      const buf = new Uint8Array(size * size * 4);
      for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) buf[(y * size + x) * 4 + 3] = c.a;
      expect(analyzeRgba(buf, size, size, ALPHA_VISIBLE, CORNER, CORNER_OPAQUE)).toEqual(analyzeAlpha(buf, size, size));
    }
    expect(analyzeRgba(new Uint8Array(size * size * 4), size, size, ALPHA_VISIBLE, CORNER, CORNER_OPAQUE)).toEqual(analyzeAlpha(new Uint8Array(size * size * 4), size, size));
  });
});
