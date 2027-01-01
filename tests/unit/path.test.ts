import { describe, expect, it } from 'vitest';
import * as paths from '../../src/system/fs/path';

describe('paths', () => {
  it('normalizes', () => {
    expect(paths.normalize('/a//b/./c/../d/')).toBe('/a/b/d');
    expect(paths.normalize('/../..')).toBe('/');
  });
  it('splits', () => {
    expect(paths.dirname('/Users/guest/a.txt')).toBe('/Users/guest');
    expect(paths.dirname('/a')).toBe('/');
    expect(paths.basename('/Users/guest/a.txt')).toBe('a.txt');
    expect(paths.extname('/x/Photo.JPG')).toBe('jpg');
    expect(paths.stem('/x/archive.tar.gz')).toBe('archive.tar');
  });
  it('resolves relative to a folder and home', () => {
    expect(paths.resolve('/Users/guest', 'Documents', '/Users/guest')).toBe('/Users/guest/Documents');
    expect(paths.resolve('/Users/guest/Documents', '..', '/Users/guest')).toBe('/Users/guest');
    expect(paths.resolve('/tmp', '~/Music', '/Users/guest')).toBe('/Users/guest/Music');
    expect(paths.resolve('/tmp', '/etc', '/Users/guest')).toBe('/etc');
  });
  it('knows what is inside what', () => {
    expect(paths.isInside('/a/b/c', '/a/b')).toBe(true);
    expect(paths.isInside('/a/bc', '/a/b')).toBe(false);
  });
  it('picks free names the way Finder does', () => {
    expect(paths.uniqueName('untitled folder', ['untitled folder'])).toBe('untitled folder 2');
    expect(paths.uniqueName('a.txt', ['a.txt', 'a 2.txt'])).toBe('a 3.txt');
    expect(paths.uniqueName('b.txt', ['a.txt'])).toBe('b.txt');
  });
  it('rejects names a filesystem cannot hold', () => {
    expect(paths.validName('a/b')).not.toBeNull();
    expect(paths.validName('')).not.toBeNull();
    expect(paths.validName('notes.txt')).toBeNull();
  });
});
