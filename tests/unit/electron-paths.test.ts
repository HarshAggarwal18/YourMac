import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { createPathMap } = createRequire(import.meta.url)('../../electron/paths.cjs');

describe('Windows path mapping', () => {
  const m = createPathMap({ home: 'C:\\Users\\Ada', user: 'Ada', platform: 'win32' });
  it('maps the home folder', () => {
    expect(m.toHost('/Users/Ada')).toBe('C:\\Users\\Ada');
    expect(m.toHost('/Users/Ada/Documents/a b.txt')).toBe('C:\\Users\\Ada\\Documents\\a b.txt');
    expect(m.toMac('C:\\Users\\Ada\\Desktop')).toBe('/Users/Ada/Desktop');
  });
  it('maps drives to /Volumes', () => {
    expect(m.toHost('/Volumes/D/Games')).toBe('D:\\Games');
    expect(m.toHost('/Volumes/c')).toBe('C:\\');
    expect(m.toMac('D:\\Games\\x')).toBe('/Volumes/D/Games/x');
    expect(m.toMac('C:\\Windows')).toBe('/Volumes/C/Windows');
  });
  it('does not let .. escape the home mapping', () => {
    expect(() => m.toHost('/Users/Ada/../Bob')).toThrow();
  });
  it('rejects paths with no host location', () => {
    expect(() => m.toHost('/etc/passwd')).toThrow();
    expect(() => m.toHost('relative')).toThrow();
    expect(() => m.toHost('/Volumes/Root/etc')).toThrow();
  });
  it('round-trips', () => {
    for (const p of ['/Users/Ada/Music/x.mp3', '/Volumes/E/Photos/2024', '/Users/Ada']) expect(m.toMac(m.toHost(p))).toBe(p);
  });
});

describe('Linux path mapping', () => {
  const m = createPathMap({ home: '/home/ada', user: 'ada', platform: 'linux' });
  it('maps home and the root volume', () => {
    expect(m.toHost('/Users/ada/Desktop')).toBe('/home/ada/Desktop');
    expect(m.toHost('/Volumes/Root/etc')).toBe('/etc');
    expect(m.toMac('/home/ada/Music')).toBe('/Users/ada/Music');
    expect(m.toMac('/srv/data')).toBe('/Volumes/Root/srv/data');
  });
});
