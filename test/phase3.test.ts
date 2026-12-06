import { describe, expect, it } from 'vitest';
import { formatOutcomes, parseOutcomes, resolveCustomMove, normalizeCustomRoll } from '../src/engine/moves.js';
import { defaultStats } from '../src/engine/sheet.js';
import {
  autocomplete,
  buttonId,
  click,
  dungeonWorld,
  dwTableWithCharacter,
  fixedRng,
  isPrivate,
  newChannel,
  run,
  submit,
  textOf,
} from './helpers.js';

const game = dungeonWorld();

describe('parseOutcomes / formatOutcomes', () => {
  it('reads markers with or without colons, and continuation lines', () => {
    expect(parseOutcomes('10+: You do it.\n7–9 you do it, but\nat a cost\n6- GM move\n12+) Grace')).toEqual({
      hit: 'You do it.',
      partial: 'you do it, but\nat a cost',
      miss: 'GM move',
      critical: 'Grace',
    });
    expect(parseOutcomes('')).toEqual({});
  });

  it('rejects text before the first marker and repeated markers', () => {
    expect(() => parseOutcomes('You do it')).toThrow(/Start each outcome/);
    expect(() => parseOutcomes('10+ a\n10+ b')).toThrow(/written twice/);
  });

  it('round-trips through formatOutcomes', () => {
    const o = { hit: 'A', partial: 'B\nmore', miss: 'C' };
    expect(parseOutcomes(formatOutcomes(o))).toEqual(o);
  });
});

describe('custom move engine', () => {
  const stats = { ...defaultStats(game), str: 2 };
  it('normalizes rolls and checks stats against the game', () => {
    expect(normalizeCustomRoll(game, ' + STR ')).toBe('+str');
    expect(normalizeCustomRoll(game, '2d6 - 1 + level')).toBe('2d6-1+lvl');
    expect(normalizeCustomRoll(game, '')).toBe('');
    expect(() => normalizeCustomRoll(game, '+luck')).toThrow(/no stat `luck`/);
  });

  it('bands 2d6 rolls and leaves other dice unbanded', () => {
    const move = { slug: 's', name: 'S', text: 't', roll: '+str', hit: 'H', partial: 'P', miss: 'M' };
    expect(resolveCustomMove(game, move, { stats }, fixedRng(3, 3))).toMatchObject({ band: 'partial', outcome: 'P' });
    expect(resolveCustomMove(game, { ...move, roll: '1d6' }, { stats }, fixedRng(4))).toMatchObject({ kind: 'dice' });
    expect(resolveCustomMove(game, { ...move, roll: '' }, { stats }, fixedRng(4))).toEqual({ kind: 'text' });
  });
});

describe('/gear and /notes', () => {
  it('adds, lists, edits, moves, removes and clears', async () => {
    const who = await dwTableWithCharacter();
    for (const item of ['Rope', 'Torch', 'Rations']) await run(who, 'gear', 'add', { text: item });
    expect(textOf(await run(who, 'gear', 'list'))).toBe('Bambino\nGear\n1. Rope\n2. Torch\n3. Rations');
    expect(isPrivate(await run(who, 'gear', 'list'))).toBe(true);

    await run(who, 'gear', 'move', { from: 3, to: 1 });
    await run(who, 'gear', 'edit', { number: 2, text: 'Rope (50 ft)' });
    expect(textOf(await run(who, 'gear', 'remove', { number: 3 }))).toBe('Bambino\nRemoved item 3: Torch');
    expect(textOf(await run(who, 'gear', 'list', { share: true }))).toBe('Bambino\nGear\n1. Rations\n2. Rope (50 ft)');

    expect(textOf(await run(who, 'gear', 'remove', { number: 9 }))).toMatch(/no number 9.*1 to 2/);
    expect(textOf(await run(who, 'gear', 'move', { from: 1, to: 5 }))).toMatch(/1 to 2/);

    // Notes are a separate list.
    await run(who, 'notes', 'add', { text: 'Keeler is a suspect' });
    const sheet = textOf(await run(who, 'character', 'show'));
    expect(sheet).toMatch(/\*\*Gear\*\*\n1\. Rations\n2\. Rope \(50 ft\)\n\n\*\*Notes\*\*\n1\. Keeler is a suspect/);

    expect(textOf(await run(who, 'gear', 'clear', { confirm: false }))).toMatch(/Nothing removed/);
    expect(textOf(await run(who, 'gear', 'clear', { confirm: true }))).toMatch(/Removed all gear \(2\)/);
    expect(textOf(await run(who, 'gear', 'list'))).toMatch(/no gear yet/);
  });

  it('clears gear and notes when a character is replaced', async () => {
    const who = await dwTableWithCharacter();
    await run(who, 'gear', 'add', { text: 'Old sword' });
    await run(who, 'character', 'new', { name: 'Fresh', replace: true });
    expect(textOf(await run(who, 'gear', 'list'))).toMatch(/no gear yet/);
  });

  it('needs a character', async () => {
    const who = { channel: newChannel() };
    await run(who, 'game', 'set', { game: 'dungeon-world' });
    expect(textOf(await run(who, 'gear', 'add', { text: 'x' }))).toMatch(/\/character new/);
  });
});

describe('/custom-move', () => {
  const form = {
    name: 'Run Away!',
    roll: '+dex',
    text: 'When you flee, roll +DEX.',
    outcomes: '10+: Clean escape.\n7-9: You get away, but drop something.\n6-: Caught.',
  };

  it('opens a form, saves it, and makes it usable through /move', async () => {
    const who = await dwTableWithCharacter();
    const opened = await run(who, 'custom-move', 'create');
    expect(opened.type).toBe(9);
    expect(opened.data.custom_id).toBe('custom-move:create:');
    expect(opened.data.components).toHaveLength(4);

    const saved = await submit(who, 'custom-move:create:', form);
    expect(textOf(saved)).toMatch(/New custom move: Run Away![\s\S]*Roll: \+dex/);

    const choices = await autocomplete(who, 'move', { name: 'run' }, 'name');
    expect(choices[0]).toEqual({ name: 'Run Away! · Custom', value: 'custom:run-away' });

    const rolled = await run(who, 'move', undefined, { name: 'custom:run-away' });
    expect(textOf(rolled)).toMatch(
      /Run Away![\s\S]*2d6 \(\d, \d\) \+ DEX \(0\)[\s\S]*(Clean escape|drop something|Caught)/,
    );
    expect(rolled.data.embeds[0].footer.text).toBe('Dungeon World · Custom move');
    // Typing the name (not picking from autocomplete) also finds it.
    expect(textOf(await run(who, 'move', undefined, { name: 'Run Away' }))).toMatch(/When you flee/);

    expect(textOf(await run(who, 'custom-move', 'list'))).toMatch(/Run Away!\*\* \(roll \+dex\)/);
  });

  it('pre-fills the edit form and saves changes, including renames', async () => {
    const who = await dwTableWithCharacter();
    await submit(who, 'custom-move:create:', form);
    const opened = await run(who, 'custom-move', 'edit', { name: 'run-away' });
    expect(opened.data.custom_id).toBe('custom-move:edit:run-away');
    const fields = Object.fromEntries(
      opened.data.components.map((l: any) => [l.component.custom_id, l.component.value]),
    );
    expect(fields).toMatchObject({
      name: 'Run Away!',
      roll: '+dex',
      outcomes: expect.stringContaining('7-9: You get away'),
    });

    await submit(who, 'custom-move:edit:run-away', { ...form, name: 'Retreat', roll: '', outcomes: '' });
    const list = textOf(await run(who, 'custom-move', 'list'));
    expect(list).toContain('**Retreat**');
    expect(list).not.toContain('Run Away');
    expect(textOf(await run(who, 'move', undefined, { name: 'retreat' }))).not.toContain('🎲');
  });

  it('returns the draft when the form has a problem', async () => {
    const who = await dwTableWithCharacter();
    const bad = await submit(who, 'custom-move:create:', { ...form, roll: '+luck' });
    expect(isPrivate(bad)).toBe(true);
    expect(textOf(bad)).toMatch(/no stat `luck`[\s\S]*Here's what you wrote[\s\S]*When you flee/);
    const unbanded = await submit(who, 'custom-move:create:', { ...form, roll: '1d6' });
    expect(textOf(unbanded)).toMatch(/Outcomes only apply/);
    await submit(who, 'custom-move:create:', form);
    expect(textOf(await submit(who, 'custom-move:create:', form))).toMatch(/already a custom move called/);
  });

  it('deletes', async () => {
    const who = await dwTableWithCharacter();
    await submit(who, 'custom-move:create:', form);
    expect(textOf(await run(who, 'custom-move', 'delete', { name: 'run-away' }))).toMatch(/Deleted/);
    expect(textOf(await run(who, 'custom-move', 'list'))).toMatch(/No custom moves/);
  });
});

describe('/campaign', () => {
  it('links a channel to another channel’s campaign and unlinks it', async () => {
    const main = await dwTableWithCharacter('u1', 'Shared Hero');
    const side = { channel: newChannel(), user: 'u1' };
    const linked = await run(side, 'campaign', 'link', { channel: main.channel });
    expect(textOf(linked)).toMatch(/now shares the Dungeon World campaign/);
    expect(textOf(await run(side, 'character', 'show'))).toMatch(/^Shared Hero/);
    expect(textOf(await run(side, 'game', 'info'))).toMatch(
      new RegExp(`Channels:\\*\\* <#${main.channel}>, <#${side.channel}>`),
    );

    expect(textOf(await run(side, 'campaign', 'link', { channel: main.channel }))).toMatch(/already part/);
    expect(textOf(await run(side, 'campaign', 'unlink'))).toMatch(/continues in 1 other channel/);
    expect(textOf(await run(side, 'character', 'show'))).toMatch(/\/game set/);
  });

  it('refuses links to channels without a game or in another server', async () => {
    const here = { channel: newChannel() };
    expect(textOf(await run(here, 'campaign', 'link', { channel: newChannel() }))).toMatch(/isn't playing a game/);
    const other = await dwTableWithCharacter();
    // Pretend that campaign belongs to another server.
    const { appEnv } = await import('./helpers.js');
    await appEnv()
      .DB.prepare(
        "UPDATE campaigns SET guild_id = 'g2' WHERE id = (SELECT campaign_id FROM campaign_channels WHERE channel_id = ?)",
      )
      .bind(other.channel)
      .run();
    expect(textOf(await run(here, 'campaign', 'link', { channel: other.channel }))).toMatch(/same server/);
  });
});

describe('/character edit', () => {
  it('opens a pre-filled form and applies changes', async () => {
    const who = await dwTableWithCharacter();
    await run(who, 'stat', 'set', { values: 'str+2 dam d8' });
    const opened = await run(who, 'character', 'edit');
    const stats = opened.data.components[1].component.value as string;
    expect(stats).toBe('str +2\ndex 0\ncon 0\nint 0\nwis 0\ncha 0\ndam d8\nhp 0\nlvl 1\nxp 0');

    const saved = await submit(who, 'character:edit:', {
      name: 'Bambino the Bold',
      stats: stats.replace('hp 0', 'hp 19').replace('dex 0', 'dex -1'),
    });
    expect(textOf(saved)).toBe(
      'Bambino the Bold\n**Name:** Bambino → Bambino the Bold\n**DEX:** 0 → -1\n**HP:** 0 → 19',
    );
    expect(textOf(await submit(who, 'character:edit:', { name: 'Bambino the Bold', stats: '' }))).toMatch(/No changes/);
    expect(textOf(await submit(who, 'character:edit:', { name: 'X', stats: 'dam d7' }))).toMatch(/one of d4/);
  });
});

describe('buttons', () => {
  it('lets anyone re-roll a move with their own character', async () => {
    const who = await dwTableWithCharacter('u1', 'First');
    await run(who, 'stat', 'set', { values: 'str+2' });
    const res = await run(who, 'move', undefined, { name: 'hack-and-slash', bonus: '+1' });
    expect(buttonId(res)).toBe('move:roll:hack-and-slash||+1|');

    const other = { ...who, user: 'u2' };
    await run(other, 'character', 'new', { name: 'Second' });
    const again = await click(other, buttonId(res)!);
    expect(textOf(again)).toMatch(/^Second\nHack and Slash[\s\S]*STR \(0\) \+ 1/);
  });

  it('has no button on text moves, and re-rolls /roll expressions', async () => {
    const who = await dwTableWithCharacter();
    expect(buttonId(await run(who, 'move', undefined, { name: 'end-of-session' }))).toBeUndefined();
    const roll = await run(who, 'roll', undefined, { dice: '1d8 + 2' });
    expect(buttonId(roll)).toBe('roll:again:1d8+2');
    expect(textOf(await click(who, 'roll:again:1d8+2'))).toMatch(/🎲 1d8\+2/);
  });

  it('answers unknown buttons politely', async () => {
    expect(textOf(await click({ channel: newChannel() }, 'nope:x:y'))).toMatch(/no longer supported/);
  });
});
