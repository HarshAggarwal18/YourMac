import { describe, expect, it } from 'vitest';
import { convert, evaluate, formatNumber, looksLikeMath } from '../../src/system/calc';

describe('evaluate', () => {
  it.each([
    ['1+2*3', 7],
    ['(1+2)*3', 9],
    ['2^10', 1024],
    ['10/4', 2.5],
    ['-3+5', 2],
    ['12*(3+4)', 84],
  ])('%s = %d', (src, value) => {
    expect(evaluate(src)).toBeCloseTo(value);
  });

  it('rejects input that is not arithmetic', () => {
    expect(evaluate('hello')).toBeNull();
    expect(evaluate('1+')).toBeNull();
    expect(evaluate('alert(1)')).toBeNull();
  });

  it('recognises math', () => {
    expect(looksLikeMath('3*4')).toBe(true);
    expect(looksLikeMath('notes')).toBe(false);
  });
});

describe('formatNumber', () => {
  it('trims floating point noise', () => {
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
  });
});

describe('convert', () => {
  it('converts lengths and temperatures', () => {
    expect(convert('2 km to m')?.result).toBeCloseTo(2000);
    expect(convert('212 f to c')?.result).toBeCloseTo(100);
  });
  it('refuses mismatched units', () => {
    expect(convert('2 km to kg')).toBeNull();
  });
});
