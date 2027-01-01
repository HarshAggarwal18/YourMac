import { describe, expect, it } from 'vitest';
import { matches, parseShortcut, pcLabel } from '../../src/system/shortcuts';

const key = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}, k = code) =>
  ({ code, key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }) as unknown as KeyboardEvent;

describe('parseShortcut', () => {
  it('reads Mac glyphs', () => {
    expect(parseShortcut('⇧⌘N')).toEqual({ cmd: true, ctrl: false, alt: false, shift: true, code: 'KeyN' });
    expect(parseShortcut('⌘,').code).toBe('Comma');
    expect(parseShortcut('⌘+').code).toBe('Equal');
  });
});

describe('PC mapping', () => {
  it('labels shortcuts for a PC keyboard', () => {
    expect(pcLabel('⇧⌘N')).toBe('Ctrl+Shift+N');
    expect(pcLabel('⌃⌘Q')).toBe('Ctrl+Alt+Q');
    expect(pcLabel('⌥⌘⎋')).toBe('Ctrl+Alt+Esc');
  });
  it('matches Ctrl for ⌘ on a PC', () => {
    expect(matches(key('KeyN', { ctrlKey: true, shiftKey: true }), '⇧⌘N', false)).toBe(true);
    expect(matches(key('KeyN', { ctrlKey: true }), '⇧⌘N', false)).toBe(false);
    expect(matches(key('KeyN', { metaKey: true, shiftKey: true }), '⇧⌘N', false)).toBe(false);
  });
  it('matches ⌘ on a Mac', () => {
    expect(matches(key('KeyN', { metaKey: true, shiftKey: true }), '⇧⌘N', true)).toBe(true);
  });
  it('treats the numpad like the main keys', () => {
    expect(matches(key('Numpad1', { ctrlKey: true }, '1'), '⌘1', false)).toBe(true);
  });
});
