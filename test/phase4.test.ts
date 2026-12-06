import { describe, expect, it } from 'vitest';
import { makeMoveCommand } from '../src/commands/move.js';
import { statExample } from '../src/commands/context.js';
import { makeGenerateCommand } from '../src/commands/generate.js';
import { resolveMove } from '../src/engine/moves.js';
import { defaultStats } from '../src/engine/sheet.js';
import { applySpikes, setSpikes } from '../src/engine/spikes.js';
import { allGames, findMove, getGame } from '../src/games/index.js';
import {
  autocomplete,
  buttonId,
  click,
  fixedRng,
  isPrivate,
  run,
  runCommand,
  tableWithCharacter,
  textOf,
} from './helpers.js';

describe('every game', () => {
  it.each(allGames.map((g) => [g.id]))('%s: set game, create a character, set stats, roll a move', async (id) => {
    const game = getGame(id)!;
    const who = await tableWithCharacter(id);
    const set = await run(who, 'stat', 'set', { values: statExample(game) });
    expect(isPrivate(set), textOf(set)).toBe(false);

    const fixed = game.moves.find((m) => typeof m.roll === 'string' && m.roll !== 'plain' && m.roll !== 'choose');
    const chosen = game.moves.find((m) => m.roll === 'choose' || (typeof m.roll === 'object' && 'choose' in m.roll))!;
    const res = fixed
      ? await run(who, 'move', undefined, { name: fixed.id })
      : await run(who, 'move', undefined, { name: chosen.id, stat: game.stats.find((s) => s.type === 'modifier')!.id });
    expect(textOf(res)).toMatch(/🎲 2d6 \(\d, \d\)/);
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/^Hero\n/);
    expect(textOf(await run(who, 'game', 'info'))).toContain(game.name);
  });
});

describe('relations', () => {
  it('Hx wraps at +4 and marks experience (Apocalypse World)', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    await run(who, 'hx', 'set', { name: 'Lucky', value: 3 });
    const wrapped = textOf(await run(who, 'hx', 'add', { name: 'lucky' }));
    expect(wrapped).toContain('**Hx with Lucky:** +3 → +1');
    expect(wrapped).toContain('resets to +1 and you mark experience');
    expect(wrapped).toMatch(/\*\*\w+:\*\* 0 \/ 5 → 1 \/ 5/);
    const down = textOf(await run(who, 'hx', 'subtract', { name: 'Lucky', amount: 4 }));
    expect(down).toMatch(/resets to 0/);
    expect(textOf(await run(who, 'hx', 'list'))).toMatch(/Lucky 0/);
  });

  it('adds Hx to a roll with /move with', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    await run(who, 'hx', 'set', { name: 'Lucky', value: 2 });
    const choices = await autocomplete(who, 'move', { name: 'help', with: 'lu' }, 'with');
    expect(choices).toEqual([{ name: 'Lucky (Hx 2)', value: 'Lucky' }]);
    const res = await run(who, 'move', undefined, { name: 'help-or-interfere', with: 'Lucky' });
    expect(textOf(res)).toMatch(/\+ Hx with Lucky \(2\) = /);
    expect(buttonId(res)).toBe('move:roll:help-or-interfere|||Lucky');
  });

  it('debts have sides and never go below zero (Urban Shadows)', async () => {
    const who = await tableWithCharacter('urban-shadows');
    await run(who, 'debts', 'gain', { name: 'Marcus', side: 'owed_to_you', amount: 2 });
    expect(textOf(await run(who, 'debts', 'spend', { name: 'Marcus', side: 'owed_to_you', amount: 3 }))).toMatch(
      /only 2/,
    );
    await run(who, 'debts', 'gain', { name: 'The Duke', side: 'you_owe' });
    const list = textOf(await run(who, 'debts', 'list'));
    expect(list).toMatch(/\*\*Owes you\*\*\n• Marcus \(2\)\n\n\*\*You owe\*\*\n• The Duke \(1\)/);
    await run(who, 'debts', 'spend', { name: 'marcus', side: 'owed_to_you', amount: 2 });
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/Debts \(You owe\):\*\* The Duke \(1\)/);
  });

  it('influence is on or off (Masks), and strings show spend options (Monsterhearts)', async () => {
    const masks = await tableWithCharacter('masks');
    await run(masks, 'influence', 'add', { name: 'Doc', side: 'over_you' });
    expect(textOf(await run(masks, 'influence', 'add', { name: 'doc', side: 'over_you' }))).toMatch(/already/);
    const mh = await tableWithCharacter('monsterhearts');
    await run(mh, 'strings', 'gain', { name: 'Ash', amount: 2 });
    const spent = textOf(await run(mh, 'strings', 'spend', { name: 'Ash' }));
    expect(spent).toMatch(/Strings with Ash:\*\* 2 → 1/);
    expect(spent.split('\n').length).toBeGreaterThan(3);
  });

  it('suggests campaign characters and refuses games without the relation', async () => {
    const who = await tableWithCharacter('apocalypse-world', 'u1', 'Me');
    await run({ ...who, user: 'u2' }, 'character', 'new', { name: 'Keeler' });
    expect(await autocomplete(who, 'hx', { name: 'kee' }, 'name')).toEqual([{ name: 'Keeler', value: 'Keeler' }]);
    const dw = await tableWithCharacter('dungeon-world');
    expect(textOf(await run(dw, 'hx', 'list'))).toMatch(/Dungeon World doesn't use \/hx/);
  });
});

describe('/mark and /clear', () => {
  it('marks conditions that penalize moves, and clears them (Masks)', async () => {
    const who = await tableWithCharacter('masks');
    expect(await autocomplete(who, 'mark', { what: 'afr' }, 'what')).toEqual([
      { name: 'Afraid (Conditions)', value: 'c:conditions:afraid' },
    ]);
    expect(textOf(await run(who, 'mark', undefined, { what: 'c:conditions:afraid' }))).toMatch(/Marked Afraid/);
    const masks = getGame('masks')!;
    const engage = masks.moves.find((m) =>
      masks.stats.some(
        (s) => s.type === 'checks' && s.choices?.some((c) => c.id === 'afraid' && c.affects?.moves.includes(m.id)),
      ),
    )!;
    expect(textOf(await run(who, 'move', undefined, { name: engage.id }))).toMatch(/− Afraid \(2\)/);
    for (const c of ['angry', 'guilty', 'hopeless']) await run(who, 'mark', undefined, { what: c });
    expect(textOf(await run(who, 'mark', undefined, { what: 'insecure' }))).toMatch(/All five conditions marked/);
    expect(textOf(await run(who, 'mark', undefined, { what: 'afraid' }))).toMatch(/already marked/);
    expect(textOf(await run(who, 'clear', undefined, { what: 'c:conditions' }))).toMatch(/Cleared all conditions/);
  });

  it('takes free-text conditions (Monsterhearts) and ticks tracks', async () => {
    const who = await tableWithCharacter('monsterhearts');
    await run(who, 'mark', undefined, { what: 'Heartbroken' });
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/Conditions:\*\* Heartbroken/);
    expect(textOf(await run(who, 'clear', undefined, { what: 'c:conditions:Heartbroken' }))).toMatch(
      /Cleared Heartbroken/,
    );
    expect(textOf(await run(who, 'mark', undefined, { what: 'xp' }))).toMatch(/0 \/ 5 → 1 \/ 5/);
  });

  it('marks factions and resets corruption (Urban Shadows)', async () => {
    const who = await tableWithCharacter('urban-shadows');
    await run(who, 'mark', undefined, { what: 'night' });
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/Faction marks:\*\* Night/);
    await run(who, 'stat', 'set', { values: 'corruption 5' });
    expect(textOf(await run(who, 'clear', undefined, { what: 'corruption' }))).toMatch(/5 \/ 5 · .* → 0 \/ 5/);
  });
});

describe('stat types', () => {
  it('harm clocks show their labels and cap (Apocalypse World)', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    expect(textOf(await run(who, 'stat', 'set', { values: 'harm 4' }))).toMatch(
      /It's 0 o'clock → It's 10 o'clock\. This is serious\./,
    );
    expect(textOf(await run(who, 'stat', 'shift', { changes: 'harm+5' }))).toMatch(
      /Life has become untenable\. \(capped at 6\)/,
    );
  });

  it('track notes follow thresholds (Monster of the Week)', async () => {
    const who = await tableWithCharacter('motw');
    expect(textOf(await run(who, 'stat', 'set', { values: 'harm 4' }))).toMatch(/4 \/ 7 · Unstable!/);
    expect(textOf(await run(who, 'stat', 'shift', { changes: 'harm+3' }))).toMatch(/7 \/ 7 · Dying!/);
  });

  it('labels cap with a note (Masks) and shared stats belong to the table', async () => {
    const who = await tableWithCharacter('masks');
    expect(textOf(await run(who, 'stat', 'shift', { changes: 'danger+5' }))).toMatch(
      /capped at 3\. Labels can't go above/,
    );
    expect(textOf(await run(who, 'stat', 'shift', { changes: 'team+2' }))).toMatch(/Team:\*\* 0 → 2 \(shared\)/);
    const other = { ...who, user: 'u2' };
    expect(textOf(await run(other, 'mark', undefined, { what: 't:team' }))).toMatch(/2 → 3/);
    expect(textOf(await run(who, 'game', 'info'))).toMatch(/Team \(shared\):\*\* 3/);
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/Team \(shared\):\*\* 3/);
  });

  it('rolls + the number of conditions (Masks Take a Powerful Blow)', async () => {
    const masks = getGame('masks')!;
    const blow = masks.moves.find((m) => typeof m.roll === 'object' && 'count' in m.roll)!;
    const stats = { ...defaultStats(masks), conditions: ['afraid', 'angry'] };
    const r = resolveMove(masks, blow, { stats }, fixedRng(3, 3));
    expect(r.kind === 'banded' && r.roll.total).toBe(8);
  });
});

describe('on a miss (Masks Potential)', () => {
  it('marks Potential only when the table turns the rule on', async () => {
    const who = await tableWithCharacter('masks');
    const missing = makeMoveCommand(fixedRng(1, 1));
    const masks = getGame('masks')!;
    const move = masks.moves.find(
      (m) => m.roll && typeof m.roll === 'string' && m.roll !== 'plain' && m.roll !== 'choose',
    )!;
    expect(textOf(await runCommand(missing, who, undefined, { name: move.id }))).not.toMatch(/marked/);
    expect(await autocomplete(who, 'game', { rule: '' }, 'rule')).toEqual([
      { name: 'Potential on a miss', value: 'on_miss' },
    ]);
    await run(who, 'game', 'option', { rule: 'on_miss', on: true });
    expect(textOf(await runCommand(missing, who, undefined, { name: move.id }))).toMatch(
      /Missed: marked Potential: 0 \/ 5 → 1 \/ 5/,
    );
  });
});

describe('criticals', () => {
  it('Uncharted Worlds: 13+ replaces the 10+ result', () => {
    const uw = getGame('uncharted-worlds')!;
    const move =
      uw.moves.find(
        (m) => m.outcomes?.critical && typeof m.roll === 'string' && m.roll !== 'plain' && m.roll !== 'choose',
      ) ?? uw.moves.find((m) => m.outcomes?.critical)!;
    const stats = Object.fromEntries(uw.stats.map((s) => [s.id, 1]));
    const r = resolveMove(uw, move, { stats, chosenStat: uw.stats[0]!.id }, fixedRng(6, 6));
    expect(r).toMatchObject({ band: 'critical', outcome: move.outcomes!.critical });
    const twelve = resolveMove(uw, move, { stats, chosenStat: uw.stats[0]!.id, bonus: '-1' }, fixedRng(6, 6));
    expect(twelve).toMatchObject({ band: 'hit' });
  });
});

describe('spikes (The Veil)', () => {
  const veil = getGame('the-veil')!;
  const term = (name: string) => [
    { kind: 'dice' as const, sign: 1 as const, count: 2, sides: 6 },
    { kind: 'stat' as const, sign: 1 as const, name },
  ];

  it('locks at 5, gives +1 while spiked, and alleviates', () => {
    let state = setSpikes(undefined, 'mad', 4);
    const fifth = applySpikes(veil, term('mad'), state)!;
    expect(fifth.state).toEqual({ spikes: { mad: 5 }, locked: 'mad' });
    expect(fifth.notes[0]).toMatch(/Mad state is now spiked/);
    state = fifth.state;
    const same = applySpikes(veil, term('mad'), state)!;
    expect(same.terms[1]).toMatchObject({ kind: 'mod', sign: 1, value: 1 });
    expect(same.state.spikes.mad).toBe(4);
    const other = applySpikes(veil, term('sad'), same.state)!;
    expect(other.terms[1]).toMatchObject({ kind: 'mod', sign: -1, value: 2 });
    expect(other.state).toEqual({ spikes: { mad: 0, sad: 1 } });
    expect(other.notes[0]).toMatch(/Mad spike is alleviated/);
  });

  it('counts spikes from /move and shows them on the sheet; /spike sets them', async () => {
    const who = await tableWithCharacter('the-veil');
    const move = veil.moves.find((m) => typeof m.roll === 'object' && 'choose' in m.roll)!;
    await run(who, 'move', undefined, { name: move.id, stat: 'mad' });
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/\*\*Mad\*\* 0 •/);
    expect(textOf(await run(who, 'spike', undefined, { state: 'mad', spikes: 5 }))).toMatch(
      /Mad:\*\* •••••\s*\(spiked\)/,
    );
    expect(textOf(await run(who, 'move', undefined, { name: move.id, stat: 'sad' }))).toMatch(
      /Sad while Mad is spiked \(2\)[\s\S]*Mad spike is alleviated/,
    );
    expect(
      textOf(await run(await tableWithCharacter('masks'), 'spike', undefined, { state: 'mad', spikes: 1 })),
    ).toMatch(/doesn't use spikes/);
  });
});

describe('/generate', () => {
  it('draws from the shared cyberpunk tables', async () => {
    const who = await tableWithCharacter('the-sprawl');
    const npc = await run(who, 'generate', undefined, { what: 'npc' });
    expect(textOf(npc)).toMatch(/\*\*Name:\*\* .+\n\*\*Gender:\*\* .+[\s\S]*\*\*Cyberwear:\*\* .+/);
    expect(npc.data.embeds[0].footer.text).toMatch(/Gallagher/);
    expect(textOf(await run(who, 'generate', undefined, { what: 'drone' }))).toMatch(
      /Pick a kind of drone: tiny, small, medium, large/,
    );
    const drone = await runCommand(makeGenerateCommand(fixedRng(1)), who, undefined, { what: 'drone', kind: 'large' });
    expect(
      textOf(drone)
        .split('\n')
        .filter((l) => l.startsWith('•')),
    ).toHaveLength(7);
    expect(buttonId(drone)).toBe('generate:again:drone|large');
    expect(textOf(await click(who, 'generate:again:weapon|'))).toMatch(/Random weapon/);
    expect((await autocomplete(who, 'generate', { what: '' }, 'what')).map((c) => c.value)).toEqual([
      'npc',
      'drone',
      'weapon',
      'corp',
    ]);
    expect(textOf(await run(await tableWithCharacter('masks'), 'generate', undefined, { what: 'npc' }))).toMatch(
      /no random generators/,
    );
  });
});

it('keeps finding moves by v1 aliases and stats by v1 short names', () => {
  const uw = getGame('uncharted-worlds')!;
  expect(findMove(uw, 'nope')).toBeUndefined();
  const us = getGame('urban-shadows')!;
  expect(us.stats.find((s) => s.aliases.includes('mort'))?.id).toBe('mortality');
});
