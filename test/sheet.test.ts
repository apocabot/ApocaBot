import { describe, expect, it } from 'vitest';
import {
  applySet,
  applyShift,
  defaultStats,
  formatStat,
  parseAssignments,
  renderSheet,
  SheetError,
} from '../src/engine/sheet.js';
import { dungeonWorld } from './helpers.js';

const game = dungeonWorld();
const stat = (id: string) => game.stats.find((s) => s.id === id)!;

describe('parseAssignments', () => {
  it('accepts v1-style and spaced/equals forms', () => {
    expect(parseAssignments('str+1 dex=-2, hp 19; dam d8 xp: 3 cha -1')).toEqual([
      { token: 'str', value: '+1' },
      { token: 'dex', value: '-2' },
      { token: 'hp', value: '19' },
      { token: 'dam', value: 'd8' },
      { token: 'xp', value: '3' },
      { token: 'cha', value: '-1' },
    ]);
  });

  it.each(['', 'str', 'str+', '+1', 'str+1 banana'])('rejects %j', (input) => {
    expect(() => parseAssignments(input)).toThrow(SheetError);
  });
});

describe('applySet', () => {
  const base = defaultStats(game);

  it('sets modifiers, counters and dice, matching stats by id or label', () => {
    const { values, changes } = applySet(game, base, parseAssignments('str+2 level 3 dam d10 hp 19'));
    expect(values).toMatchObject({ str: 2, lvl: 3, dam: 'd10', hp: 19 });
    expect(changes.map((c) => c.stat.id)).toEqual(['str', 'dam', 'hp', 'lvl']);
  });

  it('computes track max from the new level in the same command', () => {
    const { values } = applySet(game, base, parseAssignments('xp 9 lvl 2'));
    expect(formatStat(game, stat('xp'), values)).toBe('9 / 9 (Level up!)');
  });

  it.each([
    ['dam d7', /Damage must be one of d4, d6, d8, d10, d12/],
    ['lvl 0', /Level must be at least 1/],
    ['xp -1', /XP must be at least 0/],
    ['dam 3', /Damage must be one of/],
    ['str d6', /STR must be a whole number/],
    ['luck 2', /Dungeon World has no stat `luck`/],
  ])('rejects %j', (input, message) => {
    expect(() => applySet(game, base, parseAssignments(input))).toThrow(message);
  });

  it('applies nothing when any assignment is invalid', () => {
    expect(() => applySet(game, base, parseAssignments('str+3 dam d7'))).toThrow(SheetError);
    expect(base.str).toBe(0);
  });
});

describe('applyShift', () => {
  const start = { ...defaultStats(game), hp: 10, xp: 7 };

  it('adds and subtracts', () => {
    const { values } = applyShift(game, start, parseAssignments('hp-3 xp+1'));
    expect(values).toMatchObject({ hp: 7, xp: 8 });
  });

  it('clamps at bounds and says so', () => {
    const { values, changes } = applyShift(game, start, parseAssignments('lvl-5'));
    expect(values.lvl).toBe(1);
    expect(changes[0]!.note).toBe('capped at 1');
  });

  it('lets a can_exceed track go past max', () => {
    expect(applyShift(game, start, parseAssignments('xp+5')).values.xp).toBe(12);
  });

  it('requires a signed amount and refuses dice stats', () => {
    expect(() => applyShift(game, start, parseAssignments('hp 3'))).toThrow(/signed amount/);
    expect(() => applyShift(game, start, parseAssignments('dam d8'))).toThrow(/is a die/);
  });
});

describe('renderSheet', () => {
  it('puts modifiers on one line, short values on the next, and shows unset dice as a dash', () => {
    const sheet = renderSheet(game, { ...defaultStats(game), str: 2, cha: -1 });
    expect(sheet.split('\n')[0]).toBe('**STR** +2 · **DEX** 0 · **CON** 0 · **INT** 0 · **WIS** 0 · **CHA** -1');
    // Short values share the second line.
    expect(sheet.split('\n')[1]).toBe('**Damage** — · **HP** 0 · **Level** 1 · **XP** 0 / 8');
  });
});
