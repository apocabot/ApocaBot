import { describe, expect, it } from 'vitest';
import { GameSchema } from '../schema/game.schema.js';
import { resolveMove, MoveError } from '../src/engine/moves.js';
import { defaultStats } from '../src/engine/sheet.js';
import { findMove, findStat, searchMoves } from '../src/games/index.js';
import { dungeonWorld, fixedRng } from './helpers.js';

const game = dungeonWorld();
const move = (id: string) => findMove(game, id)!;
const stats = { ...defaultStats(game), str: 2, wis: -1, dam: 'd8' };

describe('resolveMove', () => {
  it('returns text for moves without a roll', () => {
    expect(resolveMove(game, move('end-of-session'), { stats }, fixedRng(1))).toEqual({ kind: 'text' });
  });

  it('rolls 2d6 + the move stat and picks the outcome', () => {
    const r = resolveMove(game, move('hack-and-slash'), { stats }, fixedRng(4, 4));
    expect(r).toMatchObject({ kind: 'banded', band: 'hit', roll: { total: 10 } });
    expect(r.kind === 'banded' && r.outcome).toMatch(/^On a 10\+/);
  });

  it('adds a bonus expression, including dice', () => {
    const r = resolveMove(game, move('hack-and-slash'), { stats, bonus: '-1+1d4' }, fixedRng(1, 1, 3));
    expect(r).toMatchObject({ band: 'miss', roll: { total: 1 + 1 + 2 - 1 + 3 } });
    expect(resolveMove(game, move('hack-and-slash'), { stats, bonus: '2' }, fixedRng(1)).kind === 'banded').toBe(true);
  });

  it('uses the chosen stat for choose moves and insists on one', () => {
    const r = resolveMove(game, move('defy-danger'), { stats, chosenStat: 'WIS' }, fixedRng(5, 5));
    expect(r).toMatchObject({ roll: { total: 9 }, band: 'partial' });
    expect(() => resolveMove(game, move('defy-danger'), { stats }, fixedRng(1))).toThrow(/Pick a stat.*STR, DEX/);
    expect(() => resolveMove(game, move('defy-danger'), { stats, chosenStat: 'hp' }, fixedRng(1))).toThrow(MoveError);
  });

  it('rolls plain moves without a character', () => {
    expect(resolveMove(game, move('last-breath'), { stats: undefined }, fixedRng(6, 6))).toMatchObject({ band: 'hit' });
  });

  it('needs a character for stat moves', () => {
    expect(() => resolveMove(game, move('volley'), { stats: undefined }, fixedRng(1))).toThrow(/\/character new/);
  });

  it('rolls dice moves from a die stat, and explains an unset die', () => {
    const r = resolveMove(game, move('damage'), { stats, bonus: '+1' }, fixedRng(6));
    expect(r).toMatchObject({ kind: 'dice', roll: { total: 7 } });
    expect(() => resolveMove(game, move('damage'), { stats: defaultStats(game) }, fixedRng(1))).toThrow(
      /Damage isn't set yet.*dam d4/,
    );
  });

  it("shows 12+ as an advanced-move note in 'advanced' games", () => {
    const withCrit = {
      ...game,
      moves: game.moves.map((m) =>
        m.id === 'hack-and-slash' ? { ...m, outcomes: { ...m.outcomes!, critical: 'Twelve!' } } : m,
      ),
    };
    const r = resolveMove(withCrit, findMove(withCrit, 'hack-and-slash')!, { stats }, fixedRng(6, 6));
    expect(r).toMatchObject({ band: 'hit', advancedNote: 'Twelve!' });
    const always = { ...withCrit, critical: 'always' as const };
    expect(resolveMove(always, findMove(always, 'hack-and-slash')!, { stats }, fixedRng(6, 6))).toMatchObject({
      band: 'critical',
      outcome: 'Twelve!',
    });
  });
});

describe('searchMoves / findStat', () => {
  it('ranks exact aliases, then name prefixes, then word prefixes, then substrings', () => {
    expect(searchMoves(game, 'hack')[0]!.id).toBe('hack-and-slash');
    expect(searchMoves(game, 'slash')[0]!.id).toBe('hack-and-slash');
    expect(
      searchMoves(game, 'sc')
        .map((m) => m.id)
        .slice(0, 2),
    ).toEqual(['scout', 'scout-ahead']);
    expect(searchMoves(game, 'peril')[0]!.id).toBe('undertake-a-perilous-journey');
    expect(searchMoves(game, '').length).toBe(25);
    expect(searchMoves(game, 'zzz')).toEqual([]);
  });

  it('finds stats by id or label', () => {
    expect(findStat(game, 'Level')?.id).toBe('lvl');
    expect(findStat(game, 'DAMAGE')?.id).toBe('dam');
    expect(findStat(game, 'nope')).toBeUndefined();
  });
});

describe('GameSchema', () => {
  const minimal = {
    id: 'test-game',
    name: 'Test',
    stats: [{ id: 'cool', label: 'Cool', type: 'modifier' }],
    categories: [{ id: 'basic', name: 'Basic' }],
    moves: [
      {
        id: 'act',
        name: 'Act',
        category: 'basic',
        text: 'Do it.',
        roll: 'cool',
        outcomes: { hit: 'a', partial: 'b', miss: 'c' },
      },
    ],
  };
  const issues = (patch: (g: any) => void) => {
    const g = structuredClone(minimal);
    patch(g);
    const r = GameSchema.safeParse(g);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('accepts a minimal game', () => expect(issues(() => {})).toEqual([]));
  it('rejects unknown roll stats', () =>
    expect(issues((g) => (g.moves[0].roll = 'hot'))).toContain('"hot" is not a numeric stat in this game'));
  it('rejects rolled moves without outcomes', () =>
    expect(issues((g) => delete g.moves[0].outcomes)).toContain(
      'a move that rolls 2d6 needs outcomes (hit, partial, miss)',
    ));
  it('checks the relation a move rolls with', () => {
    expect(issues((g) => (g.moves[0].with = 'hx'))).toContain('no relation with id "hx"');
    const rel = (rollable: boolean) => (g: any) => {
      g.relations = [{ id: 'hx', label: 'Hx', description: 'Hx', kind: 'number', rollable }];
      g.moves[0].with = 'hx';
    };
    expect(issues(rel(false))).toContain('relation "hx" needs rollable: true');
    expect(issues(rel(true))).toEqual([]);
  });
  it('rejects unknown categories', () =>
    expect(issues((g) => (g.moves[0].category = 'x'))).toContain('no category with id "x"'));
  it('rejects unknown choose groups', () =>
    expect(issues((g) => (g.moves[0].roll = { choose: 'faction' }))).toContain(
      'no modifier stats have group "faction"',
    ));
  it('rejects reserved stat ids', () =>
    expect(issues((g) => (g.stats[0].id = 'plain'))).toContain('this word is reserved; pick another id'));
  it('rejects duplicate ids', () =>
    expect(issues((g) => g.moves.push({ ...g.moves[0] }))).toContain('move id "act" is used twice'));
});
