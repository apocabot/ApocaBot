import { describe, expect, it } from 'vitest';
import {
  cryptoRng,
  describeRoll,
  evaluateRoll,
  formatExpression,
  LIMITS,
  outcomeFor,
  parseRoll,
  RollError,
  withDefaultDice,
  type Rng,
} from '../src/engine/dice.js';

/** Returns the given values in order, then repeats the last one. */
function fixedRng(...values: number[]): Rng {
  let i = 0;
  return { die: () => values[Math.min(i++, values.length - 1)]! };
}
const noStats = () => undefined;

describe('parseRoll', () => {
  it('parses the legacy README examples', () => {
    expect(parseRoll('1d8 +1')).toEqual([
      { kind: 'dice', sign: 1, count: 1, sides: 8 },
      { kind: 'mod', sign: 1, value: 1 },
    ]);
    expect(parseRoll('3d6 +wis')).toEqual([
      { kind: 'dice', sign: 1, count: 3, sides: 6 },
      { kind: 'stat', sign: 1, name: 'wis' },
    ]);
    expect(parseRoll('1d10 -1 +str +1d4')).toEqual([
      { kind: 'dice', sign: 1, count: 1, sides: 10 },
      { kind: 'mod', sign: -1, value: 1 },
      { kind: 'stat', sign: 1, name: 'str' },
      { kind: 'dice', sign: 1, count: 1, sides: 4 },
    ]);
  });

  it('accepts an empty expression, a leading sign, bare d, and mixed case', () => {
    expect(parseRoll('')).toEqual([]);
    expect(parseRoll('  ')).toEqual([]);
    expect(parseRoll('-1')).toEqual([{ kind: 'mod', sign: -1, value: 1 }]);
    expect(parseRoll('D20')).toEqual([{ kind: 'dice', sign: 1, count: 1, sides: 20 }]);
    expect(parseRoll('+DEX')).toEqual([{ kind: 'stat', sign: 1, name: 'dex' }]);
  });

  it('allows spaces after signs and between terms', () => {
    expect(formatExpression(parseRoll(' 2d6 + 1 -  str '))).toBe('2d6+1-str');
  });

  it('treats stat names that start with d as stats, not dice', () => {
    expect(parseRoll('+dex')).toEqual([{ kind: 'stat', sign: 1, name: 'dex' }]);
    expect(parseRoll('2d6+danger')).toEqual([
      { kind: 'dice', sign: 1, count: 2, sides: 6 },
      { kind: 'stat', sign: 1, name: 'danger' },
    ]);
  });

  it.each([
    ['2d6 1', /\+ or -/],
    ['2d6 banana', /\+ or -/],
    ['2 d6', /\+ or -/],
    ['+', /couldn't read/],
    ['2d6+', /couldn't read/],
    ['3x', /couldn't read/],
    ['0d6', /at least one/],
    ['1d0', /at least one/],
    [`${LIMITS.maxCount + 1}d6`, /biggest roll/],
    [`1d${LIMITS.maxSides + 1}`, /biggest roll/],
    [
      Array(LIMITS.maxTerms + 1)
        .fill('+1')
        .join(''),
      /more than/,
    ],
  ])('rejects %j', (input, message) => {
    expect(() => parseRoll(input)).toThrow(RollError);
    expect(() => parseRoll(input)).toThrow(message);
  });
});

describe('withDefaultDice', () => {
  it('adds 2d6 only when there are no dice', () => {
    expect(formatExpression(withDefaultDice(parseRoll('+1')))).toBe('2d6+1');
    expect(formatExpression(withDefaultDice(parseRoll('1d8')))).toBe('1d8');
  });
});

describe('evaluateRoll', () => {
  it('totals dice, modifiers and stats with signs', () => {
    const stats = (name: string) => ({ str: 2, wis: -1 })[name];
    const result = evaluateRoll(parseRoll('1d10-1+str-1d4-wis'), fixedRng(7, 3), stats);
    expect(result.total).toBe(7 - 1 + 2 - 3 + 1);
    expect(describeRoll(result)).toBe('1d10 (7) − 1 + STR (2) − 1d4 (3) − WIS (-1)');
    expect(result.outcome).toBeUndefined();
  });

  it('reports a PbtA outcome only for a plain 2d6 move roll', () => {
    expect(evaluateRoll(parseRoll('2d6+1'), fixedRng(4, 5), noStats)).toMatchObject({ total: 10, outcome: 'hit' });
    expect(evaluateRoll(parseRoll('2d6'), fixedRng(3, 4), noStats).outcome).toBe('partial');
    expect(evaluateRoll(parseRoll('2d6+1d4'), fixedRng(6), noStats).outcome).toBeUndefined();
    expect(evaluateRoll(parseRoll('3d6'), fixedRng(6), noStats).outcome).toBeUndefined();
  });

  it('throws on unknown stats', () => {
    expect(() => evaluateRoll(parseRoll('2d6+str'), fixedRng(1), noStats)).toThrow(/Unknown stat `str`/);
  });

  it('classifies PbtA bands at the boundaries', () => {
    expect([6, 7, 9, 10].map(outcomeFor)).toEqual(['miss', 'partial', 'partial', 'hit']);
  });
});

describe('cryptoRng', () => {
  it('stays in range and covers every face', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = cryptoRng.die(6);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
      seen.add(v);
    }
    expect(seen.size).toBe(6);
  });
});
