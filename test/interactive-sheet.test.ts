import { describe, expect, it } from 'vitest';
import { allGames } from '../src/games/index.js';
import {
  choose,
  click,
  componentsOf,
  isPrivate,
  run,
  submit,
  tableWithCharacter,
  takeFollowUps,
  textOf,
} from './helpers.js';

const UPDATE = 7;
const MODAL = 9;

/** The custom_id of the sheet control matching a label/placeholder. */
function control(res: any, match: RegExp): string {
  const found = componentsOf(res).find((c) => match.test(c.label ?? c.placeholder ?? ''));
  if (!found) throw new Error(`no control matching ${match}`);
  return found.custom_id;
}

async function dwSheet() {
  const who = await tableWithCharacter('dungeon-world', 'u1', 'Bramble');
  await run(who, 'stat', 'set', { values: 'str+2 dex+1 hp 10 dam d8' });
  return { who, sheet: await run(who, 'character', 'show') };
}

describe('the interactive sheet', () => {
  it('builds controls from the game: stat roll, − / + buttons, damage die, basic moves', async () => {
    const { sheet } = await dwSheet();
    expect(isPrivate(sheet)).toBe(true);
    expect(textOf(sheet)).toMatch(/^Bramble\nDungeon World\n\*\*STR\*\* \+2/);
    const all = componentsOf(sheet);
    const statSelect = all.find((c) => c.placeholder === 'Roll a stat…');
    expect(statSelect.options.map((o: any) => o.value)).toEqual(['str', 'dex', 'con', 'int', 'wis', 'cha']);
    expect(all.filter((c) => c.type === 2).map((c) => c.label)).toEqual([
      'HP −',
      'HP +',
      'Level −',
      'Level +',
      'XP −',
      'XP +',
      'Roll Damage (d8)',
      'Add gear',
      'Add note',
      'Edit sheet',
      'Refresh',
    ]);
    const moves = all.find((c) => c.placeholder === 'Basic Moves…');
    expect(moves.options).toHaveLength(9);
    expect(moves.options.find((o: any) => o.value === 'hack-and-slash').description).toBe('Roll +STR');
    expect(all.some((c) => c.placeholder === 'Custom moves…')).toBe(false);
  });

  it('fits Discord’s limits in every game', async () => {
    for (const game of allGames) {
      const who = await tableWithCharacter(game.id);
      await run(who, 'gear', 'add', { text: 'Rope' });
      const sheet = await run(who, 'character', 'show');
      const all = componentsOf(sheet);
      expect(all.length, game.id).toBeLessThanOrEqual(40);
      for (const c of all) if (c.custom_id) expect(c.custom_id.length, c.custom_id).toBeLessThanOrEqual(100);
      for (const c of all) if (c.type === 1) expect(c.components.length, game.id).toBeLessThanOrEqual(5);
      for (const c of all) if (c.options) expect(c.options.length, game.id).toBeLessThanOrEqual(25);
    }
  });

  it('only lets the owner use it, and shows other players’ sheets read-only', async () => {
    const { who, sheet } = await dwSheet();
    const other = { ...who, user: 'u2' };
    const res = await click(other, control(sheet, /^HP \+$/));
    expect(isPrivate(res)).toBe(true);
    expect(textOf(res)).toContain("This is **Bramble**'s sheet");
    const theirs = await run(other, 'character', 'show', { player: 'u1' });
    expect(textOf(theirs)).toMatch(/^Bramble/);
    expect(componentsOf(theirs).some((c) => c.type === 1)).toBe(false);
  });

  it('adjusts numbers in place', async () => {
    const { who, sheet } = await dwSheet();
    const res = await click(who, control(sheet, /^HP −$/));
    expect(res.type).toBe(UPDATE);
    expect(textOf(res)).toContain('**HP:** 9');
    expect(textOf(await click(who, control(sheet, /^XP \+$/)))).toContain('**XP:** 1 / 8');
  });

  it('rolls a stat or a move for the table and redraws the sheet', async () => {
    const { who, sheet } = await dwSheet();
    takeFollowUps();
    const rolled = await choose(who, control(sheet, /^Roll a stat/), ['str']);
    expect(rolled.type).toBe(UPDATE);
    const [post] = takeFollowUps();
    expect(post.flags).toBeUndefined();
    expect(post.embeds[0].title).toBe('🎲 2d6+str');

    await choose(who, control(sheet, /^Basic Moves/), ['hack-and-slash']);
    expect(takeFollowUps()[0].embeds[0].title).toBe('Hack and Slash');

    await click(who, control(sheet, /^Roll Damage/));
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/DAM d8 \(\d\)/);
  });

  it('asks for the stat of a choose-a-stat move in the sheet itself', async () => {
    const { who, sheet } = await dwSheet();
    takeFollowUps();
    const asking = await choose(who, control(sheet, /^Basic Moves/), ['defy-danger']);
    expect(asking.type).toBe(UPDATE);
    expect(takeFollowUps()).toHaveLength(0);
    const picker = componentsOf(asking).find((c) => c.placeholder === 'Roll Defy Danger with…');
    await choose(who, picker.custom_id, ['dex']);
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/DEX \(1\)/);
  });

  it('shows custom moves in their own menu, and text-only moves privately', async () => {
    const { who } = await dwSheet();
    await submit(who, 'custom-move:create:', { name: 'Old Lore', roll: '', text: 'Tell us a story.' });
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    await choose(who, control(sheet, /^Custom moves/), ['custom:old-lore']);
    const [post] = takeFollowUps();
    expect(post.embeds[0].description).toContain('Tell us a story.');
  });

  it('marks fixed conditions and changes shared stats (Masks)', async () => {
    const who = await tableWithCharacter('masks');
    const sheet = await run(who, 'character', 'show');
    const marked = await choose(who, control(sheet, /^Conditions/), ['angry', 'insecure']);
    expect(textOf(marked)).toContain('**Conditions:** Angry, Insecure');
    const conditions = componentsOf(marked).find((c) => c.placeholder === 'Conditions…');
    expect(conditions.options.filter((o: any) => o.default).map((o: any) => o.value)).toEqual(['angry', 'insecure']);
    expect(textOf(await click(who, control(sheet, /^Team \+$/)))).toContain('**Team (shared):** 1');
    expect(textOf(await choose(who, control(marked, /^Conditions/), []))).toContain('**Conditions:** —');
  });

  it('adds and clears free-text conditions (Monsterhearts)', async () => {
    const who = await tableWithCharacter('monsterhearts');
    const sheet = await run(who, 'character', 'show');
    const form = await click(who, control(sheet, /^Add condition$/));
    expect(form.type).toBe(MODAL);
    const added = await submit(who, form.data.custom_id, { text: 'scared of the dark' });
    expect(added.type).toBe(UPDATE);
    expect(textOf(added)).toContain('scared of the dark');
    const cleared = await choose(who, control(added, /^Clear conditions/), ['0']);
    expect(textOf(cleared)).not.toContain('scared of the dark');
  });

  it('counts The Veil’s spikes from moves rolled on the sheet', async () => {
    const who = await tableWithCharacter('the-veil');
    const sheet = await run(who, 'character', 'show');
    const asking = await choose(who, control(sheet, /^Basic Moves/), ['risk']);
    const rolled = await choose(who, control(asking, /^Roll Risk with/), ['mad']);
    expect(textOf(rolled)).toMatch(/\*\*Mad\*\* 0 •/);
  });

  it('adds gear and notes and edits the sheet through forms', async () => {
    const { who, sheet } = await dwSheet();
    const gearForm = await click(who, control(sheet, /^Add gear$/));
    const withGear = await submit(who, gearForm.data.custom_id, { text: 'Lantern' });
    expect(textOf(withGear)).toContain('**Gear**\n1. Lantern');

    const editForm = await click(who, control(sheet, /^Edit sheet$/));
    expect(editForm.type).toBe(MODAL);
    expect(editForm.data.custom_id).toBe('character:edit:sheet');
    const edited = await submit(who, editForm.data.custom_id, { name: 'Bramble the Bold', stats: 'str +3' });
    expect(edited.type).toBe(UPDATE);
    expect(textOf(edited)).toMatch(/^Bramble the Bold\n[\s\S]*\*\*STR\*\* \+3/);
  });
});
