import { describe, expect, it } from './test-support.js';
import { compareSubset, formatValue, valuesEqual } from '../src/lib/value-compare.js';

describe('valuesEqual', () => {
  it('ignores array and key order at every depth but preserves multiplicity', () => {
    const left = [{ id: 1, tags: ['b', 'a'] }, { id: 2 }];
    expect(valuesEqual(left, [{ id: 2 }, { tags: ['a', 'b'], id: 1 }])).toBe(true);
    expect(valuesEqual([1, 1, 2], [1, 2, 2])).toBe(false);
    expect(valuesEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });

  it('distinguishes primitive types and sorts mixed arrays consistently', () => {
    const values = [1, '1', true, null, undefined];
    for (const a of values) {
      for (const b of values) expect(valuesEqual(a, b)).toBe(a === b);
    }
    expect(valuesEqual(values, [...values].reverse())).toBe(true);
  });

  it('uses JSON serialization for nested undefined values', () => {
    expect(valuesEqual({ a: undefined }, {})).toBe(true);
    expect(valuesEqual([undefined], [null])).toBe(true);
  });
});

describe('compareSubset', () => {
  const subset = { arrayMode: 'subset' } as const;

  it('treats only undefined as an unrestricted override', () => {
    expect(compareSubset(undefined, 0)).toBe(true);
    expect(compareSubset(null, null)).toBe(true);
    expect(compareSubset(null, undefined)).toBe(false);
    expect(compareSubset(false, 0)).toBe(false);
    expect(compareSubset(1, '1')).toBe(false);
    expect(compareSubset('a', 'a')).toBe(true);
  });

  it('checks supplied object fields recursively and rejects non-object targets', () => {
    expect(compareSubset({ a: { x: 1 }, b: undefined }, { a: { x: 1, y: 2 } })).toBe(true);
    expect(compareSubset({ a: { x: 1 } }, { a: {} })).toBe(false);
    for (const target of [null, undefined, [], 1]) expect(compareSubset({}, target)).toBe(false);
  });

  it('defaults to exact unordered arrays, including complete object entries', () => {
    expect(compareSubset([1, 2], [2, 1])).toBe(true);
    expect(compareSubset([1], [1, 2])).toBe(false);
    expect(compareSubset([{ id: 1 }], [{ id: 1, x: 2 }], { arrayMode: 'exact' })).toBe(false);
    expect(compareSubset([], {}, subset)).toBe(false);
  });

  it('allows extra targets in subset mode and propagates the mode to nested arrays', () => {
    expect(compareSubset([], [1], subset)).toBe(true);
    expect(compareSubset([1, 1], [1], subset)).toBe(false);
    expect(compareSubset([2], [1], subset)).toBe(false);
    expect(compareSubset([{ tags: [2] }], [{ tags: [1, 2], id: 1 }, {}], subset)).toBe(true);
  });

  it('reassigns a broad match when a later entry needs its only candidate', () => {
    const targets = [
      { id: 1, x: true },
      { id: 2, x: true },
    ];
    expect(compareSubset([{ x: true }, { id: 1 }], targets, subset)).toBe(true);
    expect(compareSubset([{ id: 1 }, { id: 1 }], targets, subset)).toBe(false);
    expect(compareSubset([1, 1], [1, 1], subset)).toBe(true);
  });
});

describe('formatValue', () => {
  it('quotes strings, prints primitives literally and uses compact JSON for collections', () => {
    expect(formatValue(undefined)).toBe('undefined');
    expect(formatValue(null)).toBe('null');
    expect(formatValue('abc')).toBe("'abc'");
    expect(formatValue(42)).toBe('42');
    expect(formatValue(false)).toBe('false');
    expect(formatValue([1, 'a'])).toBe('[1,"a"]');
    expect(formatValue({ x: true })).toBe('{"x":true}');
  });
});
