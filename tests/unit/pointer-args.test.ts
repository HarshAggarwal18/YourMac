import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { isPointerChoice, PACK_ID as PAGE_PACK_ID } from '../../src/system/pointer';

const { POINTER_COMMANDS, POINTER_TIMEOUTS, PACK_ID, applyArgs, previewArgs, pointerArgs } = createRequire(import.meta.url)('../../electron/pointer-args.cjs');

describe('cursors.apply arguments', () => {
  it('passes the style and shadow through, and nothing else', () => {
    expect(applyArgs({ style: 'graphite', shadow: true, extra: 1 })).toEqual({ style: 'graphite', shadow: true });
    expect(applyArgs({ style: 'snow' })).toEqual({ style: 'snow' });
    expect(applyArgs({ style: 'pack:my-pointers-a1b2c3', shadow: false })).toEqual({ style: 'pack:my-pointers-a1b2c3', shadow: false });
  });
  it('refuses anything that could name a path or an unknown style', () => {
    for (const style of [undefined, '', 'windows', 'Graphite', 'pack:', 'pack:../x', 'pack:A', 'pack:a/b', 'pack:a\\b', `pack:${'a'.repeat(49)}`, 'pack:a b', 7]) {
      expect(() => applyArgs({ style })).toThrow(/style/);
    }
    expect(() => applyArgs(null)).toThrow();
    expect(() => applyArgs([])).toThrow();
    expect(() => applyArgs({ style: 'graphite', shadow: 'yes' })).toThrow(/shadow/);
  });
});

describe('cursors.preview arguments', () => {
  it('accepts sizes from 16 to 128 only', () => {
    expect(previewArgs({ style: 'snow', size: 48 })).toEqual({ style: 'snow', size: 48 });
    expect(previewArgs({ style: 'graphite', size: 16, shadow: false })).toEqual({ style: 'graphite', size: 16, shadow: false });
    for (const size of [15, 129, 32.5, '48', NaN, Infinity]) expect(() => previewArgs({ style: 'snow', size })).toThrow(/size/);
  });
});

describe('the pointer commands', () => {
  it('lists the four the page may send, never validatePack', () => {
    expect(POINTER_COMMANDS).toEqual(['cursors.status', 'cursors.preview', 'cursors.apply', 'cursors.restore']);
    expect(POINTER_COMMANDS).not.toContain('cursors.validatePack');
    for (const c of POINTER_COMMANDS) expect(POINTER_TIMEOUTS[c]).toBeGreaterThan(0);
  });
  it('gives status and restore no arguments and refuses other commands', () => {
    expect(pointerArgs('cursors.status', { anything: 1 })).toEqual({});
    expect(pointerArgs('cursors.restore', { names: ['Arrow'] })).toEqual({});
    expect(() => pointerArgs('cursors.validatePack', { id: 'x' })).toThrow();
  });
  it('uses the same pack id rule as the page', () => {
    expect(PACK_ID.source).toBe(PAGE_PACK_ID.source);
    for (const v of ['graphite', 'snow', 'pack:abc-123']) {
      expect(isPointerChoice(v)).toBe(true);
      expect(() => applyArgs({ style: v })).not.toThrow();
    }
    // 'windows' is a page choice, but it is sent as cursors.restore, never as a style.
    expect(isPointerChoice('windows')).toBe(true);
    expect(() => applyArgs({ style: 'windows' })).toThrow();
  });
});
