import { describe, expect, it } from 'vitest';
import { START, toUrl } from '../../src/apps/browser/url';

describe('toUrl', () => {
  it('keeps full URLs', () => {
    expect(toUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
  });
  it('adds https to bare hosts', () => {
    expect(toUrl('example.com')).toBe('https://example.com');
    expect(toUrl('localhost:5173/x')).toBe('https://localhost:5173/x');
  });
  it('searches for anything else', () => {
    expect(toUrl('mac keyboard shortcuts')).toBe('https://duckduckgo.com/?q=mac%20keyboard%20shortcuts');
    expect(toUrl('javascript:alert(1)')).toMatch(/^https:\/\/duckduckgo\.com\//);
  });
  it('returns the start page for empty input', () => {
    expect(toUrl('  ')).toBe(START);
  });
});
