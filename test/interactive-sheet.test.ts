import { describe, expect, it } from 'vitest';
import { allGames } from '../src/games/index.js';
import {
  autocomplete,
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
  it('builds controls from the game: stat roll, Change buttons, damage die, basic moves', async () => {
    const { sheet } = await dwSheet();
    expect(isPrivate(sheet)).toBe(true);
    expect(textOf(sheet)).toMatch(/^Bramble\nDungeon World · updated <t:\d+:R>\n\*\*STR\*\* \+2/);
    const all = componentsOf(sheet);
    const statSelect = all.find((c) => c.placeholder === 'Roll a stat…');
    expect(statSelect.options.map((o: any) => o.value)).toEqual(['str', 'dex', 'con', 'int', 'wis', 'cha']);
    expect(all.filter((c) => c.type === 2).map((c) => c.label)).toEqual([
      'STR ±',
      'DEX ±',
      'CON ±',
      'INT ±',
      'WIS ±',
      'CHA ±',
      'HP ±',
      'Level ±',
      'XP ±',
      'Roll Damage (d8)',
      'Edit gear',
      'Edit notes',
      'Edit sheet',
      'Refresh',
    ]);
    const moves = all.find((c) => c.placeholder === 'Pick a basic move…');
    expect(moves.options).toHaveLength(9);
    expect(moves.options.find((o: any) => o.value === 'hack-and-slash').description).toBe('Roll +STR');
    const groups = all.find((c) => c.placeholder === 'Move group…');
    expect(groups.options.map((o: any) => [o.label, o.default ?? false])).toEqual([
      ['Your moves', false],
      ['Basic Moves', true],
      ['Special Moves', false],
      ['The Perilous Wilds', false],
    ]);
  });

  it('fits Discord’s limits in every game', async () => {
    for (const game of allGames) {
      const who = await tableWithCharacter(game.id);
      await run(who, 'gear', 'add', { text: 'Rope' });
      const plain = await run(who, 'character', 'show');
      // Favorite every move the form offers: the "Your moves" menu must fit too.
      const form = await click(who, control(plain, /^Edit sheet$/));
      const offered = form.data.components.find((c: any) => c.component.custom_id === 'fav_game').component.options;
      expect(offered.length, game.id).toBeLessThanOrEqual(25);
      const sheet = await submit(who, form.data.custom_id, {
        name: 'Hero',
        stats: '',
        fav_game: offered.map((o: any) => o.value),
      });
      expect(componentsOf(sheet).some((c) => c.placeholder === 'Pick one of your moves…')).toBe(true);
      const all = componentsOf(sheet);
      expect(all.length, game.id).toBeLessThanOrEqual(40);
      for (const c of all) if (c.custom_id) expect(c.custom_id.length, c.custom_id).toBeLessThanOrEqual(100);
      for (const c of all) if (c.type === 1) expect(c.components.length, game.id).toBeLessThanOrEqual(5);
      for (const c of all) if (c.options) expect(c.options.length, game.id).toBeLessThanOrEqual(25);
    }
  });

  it('never repeats a control id, with every kind of move opened (Discord rejects the message)', async () => {
    for (const game of allGames) {
      const who = await tableWithCharacter(game.id);
      await submit(who, 'custom-move:create:', { name: 'Fly High', roll: '+1', text: 'Up.' });
      await run(who, 'gear', 'add', { text: 'Rope' });
      await run(who, 'notes', 'add', { text: 'A note' });
      const sheet = await run(who, 'character', 'show');
      const states = [sheet];
      // Every group, and every move opened from one.
      const groups = componentsOf(sheet).find((c) => c.placeholder === 'Move group…');
      for (const g of groups.options) {
        const list = await choose(who, groups.custom_id, [g.value]);
        states.push(list);
        const moves = componentsOf(list).find((c) => c.custom_id?.startsWith('character:move:'));
        if (moves.disabled) continue; // Your moves, none picked
        for (const m of moves.options) states.push(await choose(who, moves.custom_id, [m.value]));
      }
      for (const state of states) {
        const ids = componentsOf(state)
          .map((c) => c.custom_id)
          .filter(Boolean);
        expect(new Set(ids).size, `${game.id}: ${ids.join(' ')}`).toBe(ids.length);
        expect(componentsOf(state).length, game.id).toBeLessThanOrEqual(40);
      }
    }
  });

  it('keeps the text within Discord’s limit with long gear and notes and a move open', async () => {
    const { who } = await dwSheet();
    for (let i = 0; i < 15; i++) {
      await run(who, 'gear', 'add', { text: `${i} ${'x'.repeat(280)}` });
      await run(who, 'notes', 'add', { text: `${i} ${'y'.repeat(280)}` });
    }
    const sheet = await run(who, 'character', 'show');
    const opened = await choose(who, control(sheet, /^Pick a basic move/), ['defy-danger']);
    for (const res of [sheet, opened]) {
      const total = componentsOf(res)
        .filter((c) => c.type === 10)
        .reduce((n, c) => n + c.content.length, 0);
      expect(total).toBeLessThanOrEqual(4000);
    }
    expect(textOf(opened)).toContain('Defy Danger');
  });

  it('an older sheet only applies what was toggled on it, so it can’t undo a /mark', async () => {
    const who = await tableWithCharacter('masks');
    const old = await run(who, 'character', 'show'); // nothing marked
    await run(who, 'mark', undefined, { what: 'angry' });
    // On the old sheet the player ticks Insecure: Angry (marked since) must stay.
    const res = await choose(who, control(old, /^Conditions/), ['insecure'], { components: old.data.components });
    expect(textOf(res)).toContain('**Conditions:** Angry, Insecure');
  });

  it('refuses sheets from a campaign the channel no longer plays', async () => {
    const { who, sheet } = await dwSheet();
    const ask = await run(who, 'game', 'set', { game: 'masks' });
    await click(who, ask.data.components[0].components[0].custom_id); // a new campaign in this channel
    await run(who, 'character', 'new', { name: 'Newcomer' });
    expect(textOf(await click(who, control(sheet, /^HP ±$/)))).toMatch(/campaign this channel isn't playing/);
  });

  it('undo respects bounds that depend on other stats', async () => {
    const { who, sheet } = await dwSheet();
    const level = await click(who, control(sheet, /^Level ±$/));
    takeFollowUps();
    await submit(who, level.data.custom_id, { amount: '+2' }); // Level 3, XP max 10
    const undoLevel = takeFollowUps()[0].components[0].components[0].custom_id;
    const xp = await click(who, control(sheet, /^XP ±$/));
    await submit(who, xp.data.custom_id, { amount: '=10' });
    // Putting Level back to 1 would leave XP 10 over its max of 8; DW lets XP exceed, so it's allowed here.
    const undone = await click(who, undoLevel, { embeds: [{ description: '**Level:** 1 → 3\n*a note*' }] });
    expect(undone.data.embeds[0].description).toBe('~~**Level:** 1 → 3~~ · undone\n*a note*');
  });

  it('shows a clock’s step in its Change form (Apocalypse World)', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    const sheet = await run(who, 'character', 'show');
    const form = await click(who, control(sheet, /^Harm ±$/i));
    expect(form.data.title).toBe('Change Harm (step 0 of 6)');
    expect(textOf(await submit(who, form.data.custom_id, { amount: '=4' }))).toContain("It's 10 o'clock");
  });

  it('does not post "No changes." from the edit form', async () => {
    const { who, sheet } = await dwSheet();
    const form = await click(who, control(sheet, /^Edit sheet$/));
    takeFollowUps();
    await submit(who, form.data.custom_id, { name: 'Bramble', stats: 'str +2' });
    expect(takeFollowUps()).toHaveLength(0);
  });

  it('keeps notes private: only on your own private sheet', async () => {
    const { who } = await dwSheet();
    const added = await run(who, 'notes', 'add', { text: 'Keeler is a suspect' });
    expect(isPrivate(added)).toBe(true);
    expect(isPrivate(await run(who, 'gear', 'add', { text: 'Rope' }))).toBe(false);
    expect(textOf(await run(who, 'character', 'show'))).toContain('Keeler is a suspect');
    expect(textOf(await run(who, 'character', 'show', { share: true }))).not.toContain('Keeler');
    expect(textOf(await run({ ...who, user: 'u2' }, 'character', 'show', { player: 'u1' }))).not.toContain('Keeler');
    // A redraw keeps whatever the message was: a click on a public sheet doesn't reveal notes.
    const shared = await run(who, 'character', 'show', { share: true });
    expect(textOf(await click(who, control(shared, /^Refresh$/), { flags: 32768 }))).not.toContain('Keeler');
    const mine = await run(who, 'character', 'show');
    expect(textOf(await click(who, control(mine, /^Refresh$/), { flags: 32768 | 64 }))).toContain('Keeler');
  });

  it('changes relations through a form, marks EXP when Hx wraps, and undoes both (Apocalypse World)', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    const form = await click(who, control(sheet, /^Hx ±$/));
    expect(form.type).toBe(MODAL);
    expect(form.data.title).toBe('Change Hx');
    expect(form.data.components.map((c: any) => c.component.custom_id)).toEqual(['who', 'amount', 'note']);

    const added = await submit(who, form.data.custom_id, { who: 'Lucky', amount: '+2', note: 'saved my life' });
    expect(added.type).toBe(UPDATE);
    expect(textOf(added)).toContain('**Hx:** Lucky +2');
    const [post] = takeFollowUps();
    expect(post.flags).toBeUndefined();
    expect(post.embeds[0].description).toBe('**Hx with Lucky:** — → +2\n*saved my life*');
    const firstUndo = post.components[0].components[0].custom_id;

    // +4 wraps to +1 and marks EXP, all on the first (struck-through) line.
    await submit(who, form.data.custom_id, { who: 'lucky', amount: '+2' });
    const [wrap] = takeFollowUps();
    expect(wrap.embeds[0].description).toMatch(/^\*\*Hx with Lucky:\*\* \+2 → \+1 · It reached \+4.* · .*EXP.*1/);
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/\*\*EXP\*\* 1/);

    // The first change can't be undone now; the wrap can, and takes the EXP back too.
    expect(textOf(await click(who, firstUndo))).toMatch(/has changed since/);
    const undone = await click(who, wrap.components[0].components[0].custom_id, { embeds: [wrap.embeds[0]] });
    expect(undone.data.embeds[0].description).toMatch(/^~~.*~~ · undone$/);
    const after = textOf(await run(who, 'character', 'show'));
    expect(after).toContain('**Hx:** Lucky +2');
    expect(after).toMatch(/\*\*EXP\*\* 0/);

    // Set, refuse a bare number, take the name off; undo puts it back.
    expect(textOf(await submit(who, form.data.custom_id, { who: 'Lucky', amount: '=-1' }))).toContain('Lucky -1');
    expect(textOf(await submit(who, form.data.custom_id, { who: 'Lucky', amount: '2' }))).toMatch(
      /Write `\+2` or `-2`/,
    );
    takeFollowUps();
    expect(textOf(await submit(who, form.data.custom_id, { who: 'Lucky', amount: 'x' }))).not.toContain('Hx:');
    const [removed] = takeFollowUps();
    expect(removed.embeds[0].description).toBe('Removed Lucky from your Hx.');
    await click(who, removed.components[0].components[0].custom_id);
    expect(textOf(await run(who, 'character', 'show'))).toContain('**Hx:** Lucky -1');
    // Same as /hx: the command and the sheet share one list.
    await run(who, 'hx', 'add', { name: 'Lucky', amount: 1 });
    expect(textOf(await run(who, 'character', 'show'))).toContain('**Hx:** Lucky 0');
  });

  it('changes sided and on/off relations, and posts what spending Strings does', async () => {
    // Urban Shadows: Debts ± sits on the bottom row (its Change rows are full), with a side menu.
    const us = await tableWithCharacter('urban-shadows');
    const usSheet = await run(us, 'character', 'show');
    const rows = componentsOf(usSheet).filter((c) => c.type === 1);
    expect(rows.at(-1).components.map((c: any) => c.label)).toEqual([
      'Edit gear',
      'Edit notes',
      'Debts ±',
      'Edit sheet',
      'Refresh',
    ]);
    const debts = await click(us, control(usSheet, /^Debts ±$/));
    expect(debts.data.components[1].component.options.map((o: any) => o.label)).toEqual(['Owes you', 'You owe']);
    expect(
      textOf(await submit(us, debts.data.custom_id, { who: 'Marcus', side: ['you_owe'], amount: '+2' })),
    ).toContain('**Debts (You owe):** Marcus (2)');
    expect(textOf(await submit(us, debts.data.custom_id, { who: 'Marcus', side: [], amount: '+1' }))).toMatch(
      /Pick a side/,
    );

    // Masks: Influence is on or off, chosen from a menu.
    const masks = await tableWithCharacter('masks');
    const influence = await click(masks, control(await run(masks, 'character', 'show'), /^Influence ±$/));
    const amount = influence.data.components.find((c: any) => c.component.custom_id === 'amount').component;
    expect(amount.options.map((o: any) => o.value)).toEqual(['add', 'remove']);
    expect(
      textOf(await submit(masks, influence.data.custom_id, { who: 'Nova', side: ['over_you'], amount: ['add'] })),
    ).toContain('**Influence (Has influence over you):** Nova');

    // Monsterhearts: spending a String posts the choices.
    const mh = await tableWithCharacter('monsterhearts');
    const strings = await click(mh, control(await run(mh, 'character', 'show'), /^Strings ±$/));
    await submit(mh, strings.data.custom_id, { who: 'Jess', amount: '+2' });
    takeFollowUps();
    expect(textOf(await submit(mh, strings.data.custom_id, { who: 'Jess', amount: '-1' }))).toContain(
      '**Strings:** Jess (1)',
    );
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/2 → 1\n\nWhen you spend a String/);
  });

  it('rolls help or interfere with a name from the move’s menu (+Hx)', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    const sheet = await run(who, 'character', 'show');
    const basic = componentsOf(sheet).find((c) => c.placeholder === 'Pick a basic move…');
    expect(basic.options.find((o: any) => o.value === 'help-or-interfere').description).toBe('Roll +Hx');
    // No one on the list yet: just Roll.
    const empty = await choose(who, control(sheet, /^Pick a basic move/), ['help-or-interfere']);
    expect(componentsOf(empty).some((c) => c.label === 'Roll +Hx')).toBe(true);

    const form = await click(who, control(sheet, /^Hx ±$/));
    await submit(who, form.data.custom_id, { who: 'Lucky', amount: '+2' });
    const opened = await choose(who, control(sheet, /^Pick a basic move/), ['help-or-interfere']);
    const menu = componentsOf(opened).find((c) => /^Choose who to roll with/.test(c.placeholder ?? ''));
    expect(menu.options).toEqual([{ label: 'Lucky (Hx +2)', value: 'Lucky' }]);
    const plus = await click(who, control(opened, /^Bonus \+1$/));
    takeFollowUps();
    await choose(who, control(plus, /^Choose who to roll with/), ['Lucky']);
    expect(takeFollowUps()[0].embeds[0].description).toMatch(
      /\+ 1 \+ Hx with Lucky \(2\) = |Hx with Lucky \(2\) \+ 1 = /,
    );
    await click(who, control(opened, /^Roll \(no Hx\)$/));
    expect(takeFollowUps()[0].embeds[0].description).not.toMatch(/Hx with Lucky/);
  });

  it('picks favorite moves in Edit sheet; they become the first move group and lead /move', async () => {
    const who = await tableWithCharacter('the-veil');
    await submit(who, 'custom-move:create:', { name: 'Blade Dance', roll: '+1', text: 'Spin.' });
    const sheet = await run(who, 'character', 'show');
    expect(componentsOf(sheet).some((c) => c.placeholder === 'Pick a basic move…')).toBe(true);
    // Before any are picked, Your moves says where to choose them.
    const none = await choose(who, control(sheet, /^Move group/), ['*f']);
    const disabled = componentsOf(none).find((c) => c.custom_id?.startsWith('character:move:'));
    expect(disabled).toMatchObject({ disabled: true, placeholder: 'No moves picked yet: choose them in Edit sheet' });

    const form = await click(who, control(sheet, /^Edit sheet$/));
    // Two menus: custom moves, then the game's moves outside Basic Moves.
    const menus = form.data.components.slice(2).map((c: any) => c.component);
    expect(menus.map((m: any) => [m.custom_id, m.min_values])).toEqual([
      ['fav_custom', 0],
      ['fav_game', 0],
    ]);
    expect(menus[0].options).toEqual([
      { label: 'Blade Dance', value: 'custom:blade-dance', description: 'Custom move' },
    ]);
    expect(menus[1].options.find((o: any) => o.value === 'leverage').description).toBe('Giri and Peripheral Moves');
    expect(menus[1].options.some((o: any) => o.value === 'risk')).toBe(false); // a basic move

    takeFollowUps();
    const saved = await submit(who, form.data.custom_id, {
      name: 'Hero',
      stats: '',
      fav_custom: ['custom:blade-dance'],
      fav_game: ['leverage', 'not-a-move'],
    });
    expect(saved.type).toBe(UPDATE);
    expect(takeFollowUps()).toEqual([]); // your moves are yours: not posted
    const mine = componentsOf(saved).find((c) => c.placeholder === 'Pick one of your moves…');
    expect(mine.options.map((o: any) => [o.value, o.description])).toEqual([
      ['leverage', 'Roll +Giri'],
      ['custom:blade-dance', 'Roll 1'],
    ]);
    const groups = componentsOf(saved).find((c) => c.placeholder === 'Move group…').options;
    expect(groups[0]).toMatchObject({ label: 'Your moves', description: '2 moves you picked', default: true });
    // The form shows them chosen next time.
    const again = await click(who, control(saved, /^Edit sheet$/));
    const chosen = again.data.components.flatMap((c: any) => c.component.options ?? []);
    expect(chosen.filter((o: any) => o.default).map((o: any) => o.value)).toEqual(['custom:blade-dance', 'leverage']);

    // Leverage opens with its "with…" menu once there's Giri to roll with.
    await run(who, 'giri', 'add', { name: 'Kenji', amount: 2 });
    const opened = await choose(who, control(saved, /^Pick one of your moves/), ['leverage']);
    expect(componentsOf(opened).find((c) => /^Choose who to roll with/.test(c.placeholder ?? '')).options).toEqual([
      { label: 'Kenji (Giri +2)', value: 'Kenji' },
    ]);

    // /move lists them first.
    const found = await autocomplete(who, 'move', { name: '' }, 'name');
    expect(found.slice(0, 2).map((c) => c.name)).toEqual([
      '★ Leverage · Giri and Peripheral Moves',
      '★ Blade Dance · Custom',
    ]);

    // A deleted custom move drops off; choosing none starts the sheet on Basic Moves again.
    await run(who, 'custom-move', 'delete', { name: 'blade-dance' });
    const left = await run(who, 'character', 'show');
    expect(componentsOf(left).find((c) => c.placeholder === 'Pick one of your moves…').options).toHaveLength(1);
    // A menu Discord leaves out (nothing chosen) counts as none chosen.
    const cleared = await submit(who, form.data.custom_id, { name: 'Hero', stats: '', fav_game: [] });
    expect(componentsOf(cleared).some((c) => c.placeholder === 'Pick a basic move…')).toBe(true);
  });

  it('fits up to 50 custom moves in the form, yours first, and replies privately', async () => {
    const who = await tableWithCharacter('urban-shadows');
    const other = { ...who, user: 'u2' };
    for (let i = 1; i <= 52; i++) {
      await submit(other, 'custom-move:create:', { name: `Move ${String(i).padStart(2, '0')}`, roll: '', text: 'x' });
    }
    await submit(who, 'custom-move:create:', { name: 'Zed Strike', roll: '', text: 'Mine.' });
    const menus = async () =>
      Object.fromEntries(
        (await run(who, 'character', 'edit')).data.components
          .slice(2)
          .map((c: any) => [c.component.custom_id, c.component.options.map((o: any) => o.value)]),
      );
    const first = await menus();
    expect(Object.keys(first)).toEqual(['fav_custom', 'fav_custom2', 'fav_game']);
    expect(first.fav_custom).toHaveLength(25);
    expect(first.fav_custom2).toHaveLength(25);
    expect(first.fav_game).toHaveLength(12);
    // Your own custom move makes the cut though it sorts last; two of the others don't fit.
    expect(first.fav_custom2.at(-1)).toBe('custom:zed-strike');
    expect([...first.fav_custom, ...first.fav_custom2]).not.toContain('custom:move-52');

    const form = await run(who, 'character', 'edit');
    const res = await submit(who, form.data.custom_id, { name: 'Hero', stats: '', fav_custom2: ['custom:zed-strike'] });
    expect(isPrivate(res)).toBe(true);
    expect(res.data.content).toBe('Saved. **Your moves:** Zed Strike');
    // Submitting the same choices again changes nothing, and says so.
    const again = await submit(who, form.data.custom_id, {
      name: 'Hero',
      stats: '',
      fav_custom2: ['custom:zed-strike'],
    });
    expect(again.data.embeds[0].description).toBe('No changes.');
  });

  it('picks a move group in the first menu and its moves in the second, keeping the group while you play', async () => {
    const who = await tableWithCharacter('urban-shadows');
    await submit(who, 'custom-move:create:', { name: 'Bloodhound', roll: '', text: 'Sniff.' });
    const sheet = await run(who, 'character', 'show');
    const groups = componentsOf(sheet).find((c) => c.placeholder === 'Move group…');
    expect(groups.options.map((o: any) => [o.label, o.value, o.description])).toEqual([
      ['Your moves', '*f', 'Choose them in Edit sheet'],
      ['Basic Moves', 'basic', '8 moves'],
      ['Faction Moves', 'faction', '4 moves'],
      ['Debt Moves', 'debt', '4 moves'],
      ['Corruption', 'corruption', '1 move'],
      ['Battle Moves', 'battle', '1 move'],
      ['Session Moves', 'session', '2 moves'],
      ['Custom moves', '*c', '1 made for this campaign'],
    ]);
    const debts = await choose(who, groups.custom_id, ['debt']);
    expect(componentsOf(debts).find((c) => c.placeholder === 'Move group…').options[3].default).toBe(true);
    const list = componentsOf(debts).find((c) => c.placeholder === 'Pick a debt move…');
    expect(list.options).toHaveLength(4);
    expect(
      componentsOf(await choose(who, groups.custom_id, ['corruption'])).some(
        (c) => c.placeholder === 'Pick a move (Corruption)…',
      ),
    ).toBe(true);
    expect(
      componentsOf(await choose(who, groups.custom_id, ['*c'])).some((c) => c.placeholder === 'Pick a custom move…'),
    ).toBe(true);

    // Opening, rolling and closing a move keep the group; Refresh goes back to the usual one.
    await run(who, 'stat', 'set', { values: 'blood+1 heart+1 mind+1 spirit+1' });
    const rolled = list.options.find((o: any) => o.description !== 'Read the move');
    const opened = await choose(who, list.custom_id, [rolled.value]);
    expect(textOf(opened)).toContain(rolled.label);
    const still = (res: any) => componentsOf(res).some((c) => c.placeholder === 'Pick a debt move…');
    expect(still(opened)).toBe(true);
    expect(still(await click(who, control(opened, /^Bonus \+1$/)))).toBe(true);
    const roll = componentsOf(opened).find((c) => /^character:roll:/.test(c.custom_id ?? ''));
    expect(
      still(
        roll.type === 2 ? await click(who, roll.custom_id) : await choose(who, roll.custom_id, [roll.options[0].value]),
      ),
    ).toBe(true);
    expect(still(await click(who, control(opened, /^Close$/)))).toBe(true);
    expect(still(await click(who, control(opened, /^Refresh$/)))).toBe(false);
  });

  it('adds a bonus to an opened move’s roll', async () => {
    const { who, sheet } = await dwSheet();
    const opened = await choose(who, control(sheet, /^Pick a basic move/), ['hack-and-slash']);
    const plusOne = await click(who, control(opened, /^Bonus \+1$/));
    const plusTwo = await click(who, control(plusOne, /^Bonus \+1$/));
    expect(componentsOf(plusTwo).some((c) => c.label === 'Roll +STR (+2 bonus)')).toBe(true);
    takeFollowUps();
    await click(who, control(plusTwo, /^Roll \+STR/));
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/STR \(2\) \+ 2 = /);
    // Choose-a-stat moves carry it in their stat menu.
    const defy = await choose(who, control(sheet, /^Pick a basic move/), ['defy-danger']);
    const minus = await click(who, control(defy, /^Bonus −1$/));
    await choose(who, control(minus, /^Choose a stat to roll with/), ['dex']);
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/DEX \(1\) − 1 = /);
  });

  it('changes several stats in one form and undoes them together (Masks Influence)', async () => {
    const who = await tableWithCharacter('masks');
    const sheet = await run(who, 'character', 'show');
    const form = await click(who, control(sheet, /^Danger ±$/));
    takeFollowUps();
    const res = await submit(who, form.data.custom_id, { amount: 'danger+1 savior-1', note: 'Nova said so' });
    expect(textOf(res)).toMatch(/\*\*Danger\*\* \+1 · \*\*Freak\*\* 0 · \*\*Savior\*\* -1/);
    const [post] = takeFollowUps();
    expect(post.embeds[0].description).toMatch(
      /^\*\*Danger:\*\* \+?0 → \+1 · \*\*Savior:\*\* \+?0 → -1\n\*Nova said so\*$/,
    );
    await click(who, post.components[0].components[0].custom_id, { embeds: post.embeds });
    expect(textOf(await run(who, 'character', 'show'))).toMatch(
      /\*\*Danger\*\* 0 · \*\*Freak\*\* 0 · \*\*Savior\*\* 0/,
    );
    expect(textOf(await submit(who, form.data.custom_id, { amount: 'danger 1' }))).toMatch(/danger\+1 savior-1/);
  });

  it('undoes condition changes', async () => {
    const who = await tableWithCharacter('masks');
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    await choose(who, control(sheet, /^Conditions/), ['angry']);
    const [marked] = takeFollowUps();
    const undone = await click(who, marked.components[0].components[0].custom_id, { embeds: marked.embeds });
    expect(undone.data.embeds[0].description).toBe('~~Marked Angry.~~ · undone');
    expect(textOf(await run(who, 'character', 'show'))).toContain('**Conditions:** —');
  });

  it('points to /notes when the notes are too long for one form', async () => {
    const { who, sheet } = await dwSheet();
    for (let i = 0; i < 15; i++) await run(who, 'notes', 'add', { text: `${i} ${'y'.repeat(290)}` });
    expect(textOf(await click(who, control(sheet, /^Edit notes$/)))).toMatch(/too long to edit in one form.*\/notes/);
  });

  it('only lets the owner use it, and shows other players’ sheets read-only', async () => {
    const { who, sheet } = await dwSheet();
    const other = { ...who, user: 'u2' };
    const res = await click(other, control(sheet, /^HP ±$/));
    expect(isPrivate(res)).toBe(true);
    expect(textOf(res)).toContain("This is **Bramble**'s sheet");
    const theirs = await run(other, 'character', 'show', { player: 'u1' });
    expect(textOf(theirs)).toMatch(/^Bramble/);
    expect(componentsOf(theirs).some((c) => c.type === 1)).toBe(false);
  });

  it('changes numbers through a form, posts the change, and can undo it', async () => {
    const { who, sheet } = await dwSheet();
    const form = await click(who, control(sheet, /^HP ±$/));
    expect(form.type).toBe(MODAL);
    expect(form.data.title).toBe('Change HP (now 10)');
    expect(form.data.components[1].component.placeholder).toBe('e.g. orc axe');
    takeFollowUps();

    const hit = await submit(who, form.data.custom_id, { amount: '-3', note: 'orc axe' });
    expect(hit.type).toBe(UPDATE);
    expect(textOf(hit)).toContain('**HP** 7');
    const [post] = takeFollowUps();
    expect(post.flags).toBeUndefined(); // public, even from a private sheet
    expect(post.embeds[0].description).toMatch(/HP:\*\* 10 → 7\n\*orc axe\*/);
    const undoId = post.components[0].components[0].custom_id;

    expect(textOf(await submit(who, form.data.custom_id, { amount: '=12' }))).toContain('**HP** 12');
    expect(textOf(await submit(who, form.data.custom_id, { amount: 'lots' }))).toMatch(/Write `\+1` or `-3`/);
    expect(textOf(await submit(who, form.data.custom_id, { amount: '1' }))).toMatch(/Did you mean `\+1` or `=1`\?/);
    takeFollowUps();

    // HP changed since, so the first change can't be undone any more.
    expect(textOf(await click(who, undoId))).toMatch(/has changed since/);
    const set = await submit(who, form.data.custom_id, { amount: '-2' });
    expect(textOf(set)).toContain('**HP** 10');
    const undone = await click(who, takeFollowUps()[0].components[0].components[0].custom_id, {
      embeds: [{ description: '**HP:** 12 → 10' }],
    });
    expect(undone.type).toBe(UPDATE);
    expect(undone.data.embeds[0].description).toBe('~~**HP:** 12 → 10~~ · undone');
    expect(undone.data.components).toEqual([]);
    expect(textOf(await run(who, 'character', 'show'))).toContain('**HP** 12');

    // Undo is the owner's only.
    expect(textOf(await click({ ...who, user: 'u2' }, undoId))).toContain("This is **Bramble**'s sheet");
  });

  it('changes rolled stats with a button: shift with a sign, set with =', async () => {
    const who = await tableWithCharacter('masks');
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    const form = await click(who, control(sheet, /^Danger ±$/));
    expect(form.type).toBe(MODAL);
    expect(form.data.title).toBe('Change Danger (now 0)');
    expect(form.data.components[1].component.placeholder).toBe("e.g. shifted by someone's Influence");
    expect(textOf(await submit(who, form.data.custom_id, { amount: '+1' }))).toMatch(/\*\*Danger\*\* \+1/);
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/Danger:\*\* \+?0 → \+1/);
    expect(textOf(await submit(who, form.data.custom_id, { amount: '=-2' }))).toMatch(/\*\*Danger\*\* -2/);
    // Labels stop at -2 and +3.
    expect(textOf(await submit(who, form.data.custom_id, { amount: '-1' }))).toMatch(/\*\*Danger\*\* -2/);
  });

  it('rolls a stat or a move for the table and redraws the sheet', async () => {
    const { who, sheet } = await dwSheet();
    takeFollowUps();
    const rolled = await choose(who, control(sheet, /^Roll a stat/), ['str']);
    expect(rolled.type).toBe(UPDATE);
    const [post] = takeFollowUps();
    expect(post.flags).toBeUndefined();
    expect(post.embeds[0].title).toBe('🎲 2d6+str');

    const opened = await choose(who, control(sheet, /^Pick a basic move/), ['hack-and-slash']);
    expect(opened.type).toBe(UPDATE);
    expect(takeFollowUps()).toHaveLength(0); // opening a move doesn't roll it
    expect(textOf(opened)).toContain('Hack and Slash\nWhen you attack');
    const rolled2 = await click(who, control(opened, /^Roll \+STR$/));
    expect(textOf(rolled2)).not.toContain('When you attack'); // closed after rolling
    const [move] = takeFollowUps();
    expect(move.embeds[0].title).toBe('Hack and Slash');
    expect(move.components[0].components[0].label).toBe('Roll again');

    await click(who, control(sheet, /^Roll Damage/));
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/DAM d8 \(\d\)/);
  });

  it('asks for the stat of a choose-a-stat move in the sheet itself', async () => {
    const { who, sheet } = await dwSheet();
    takeFollowUps();
    const asking = await choose(who, control(sheet, /^Pick a basic move/), ['defy-danger']);
    expect(asking.type).toBe(UPDATE);
    expect(takeFollowUps()).toHaveLength(0);
    expect(componentsOf(asking).some((c) => c.label === 'Close')).toBe(true);
    await choose(who, control(asking, /^Choose a stat to roll with/), ['dex']);
    expect(takeFollowUps()[0].embeds[0].description).toMatch(/DEX \(1\)/);
  });

  it('opens custom moves from their own menu; text-only moves have just Close', async () => {
    const { who } = await dwSheet();
    await submit(who, 'custom-move:create:', { name: 'Old Lore', roll: '', text: 'Tell us a story.' });
    await submit(who, 'custom-move:create:', { name: 'Fly High', roll: '+wis', text: 'Take to the air.' });
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    const customs = await choose(who, control(sheet, /^Move group/), ['*c']);
    const lore = await choose(who, control(customs, /^Pick a custom move/), ['custom:old-lore']);
    expect(textOf(lore)).toContain('Old Lore\nTell us a story.');
    expect(
      componentsOf(lore)
        .filter((c) => c.type === 2 && /^(Roll (?!Damage)|Close)/.test(c.label))
        .map((c) => c.label),
    ).toEqual(['Close']);
    const fly = await choose(who, control(customs, /^Pick a custom move/), ['custom:fly-high']);
    await click(who, control(fly, /^Roll \+wis$/));
    expect(takeFollowUps()[0].embeds[0].title).toBe('Fly High');
    expect(textOf(await click(who, control(lore, /^Close$/)))).not.toContain('Tell us a story.');
  });

  it('marks fixed conditions and changes shared stats (Masks)', async () => {
    const who = await tableWithCharacter('masks');
    const sheet = await run(who, 'character', 'show');
    takeFollowUps();
    const marked = await choose(who, control(sheet, /^Conditions/), ['angry', 'insecure']);
    expect(takeFollowUps()[0].embeds[0].description).toBe('Marked Angry, Insecure.');
    expect(textOf(marked)).toContain('**Conditions:** Angry, Insecure');
    const conditions = componentsOf(marked).find((c) => c.placeholder === 'Conditions…');
    expect(conditions.options.filter((o: any) => o.default).map((o: any) => o.value)).toEqual(['angry', 'insecure']);
    const team = await click(who, control(sheet, /^Team ±$/));
    expect(textOf(await submit(who, team.data.custom_id, { amount: '+2' }))).toContain('**Team (shared):** 2');
    expect(takeFollowUps()[0].embeds[0].description).toBe('**Team:** 0 → 2 (shared)');
    expect(textOf(await choose(who, control(marked, /^Conditions/), ['angry']))).toContain('**Conditions:** Angry');
    expect(takeFollowUps()[0].embeds[0].description).toBe('Cleared Insecure.');
  });

  it('adds and clears free-text conditions (Monsterhearts)', async () => {
    const who = await tableWithCharacter('monsterhearts');
    const sheet = await run(who, 'character', 'show');
    const form = await click(who, control(sheet, /^Add condition$/));
    expect(form.type).toBe(MODAL);
    const added = await submit(who, form.data.custom_id, { text: 'scared of the dark' });
    expect(added.type).toBe(UPDATE);
    expect(textOf(added)).toContain('scared of the dark');
    const cleared = await choose(who, control(added, /^Clear conditions/), ['scared of the dark']);
    expect(textOf(cleared)).not.toContain('scared of the dark');
  });

  it('counts The Veil’s spikes from moves rolled on the sheet', async () => {
    const who = await tableWithCharacter('the-veil');
    const sheet = await run(who, 'character', 'show');
    const opened = await choose(who, control(sheet, /^Pick a basic move/), ['risk']);
    const rolled = await choose(who, control(opened, /^Choose a stat to roll with/), ['mad']);
    expect(textOf(rolled)).toMatch(/\*\*Mad\*\* 0 •/);
  });

  it('edits the whole gear and notes lists in one form, and the sheet through Edit sheet', async () => {
    const { who, sheet } = await dwSheet();
    await run(who, 'gear', 'add', { text: 'Rope' });
    const gearForm = await click(who, control(sheet, /^Edit gear$/));
    expect(gearForm.data.components[0].component.value).toBe('Rope');
    takeFollowUps();
    const withGear = await submit(who, gearForm.data.custom_id, { items: 'Lantern\n\n  Torch  \n' });
    expect(textOf(withGear)).toContain('**Gear**\n1. Lantern\n2. Torch');
    expect(takeFollowUps()[0].embeds[0].description).toBe('Gear: added Lantern, Torch; removed Rope.');

    await run(who, 'notes', 'add', { text: 'First' });
    const noteForm = await click(who, control(sheet, /^Edit notes$/), { flags: 32768 | 64 });
    expect(noteForm.data.components[0].component.value).toBe('First');
    const withNotes = await submit(
      who,
      noteForm.data.custom_id,
      { items: 'First, now longer\nand on two lines\n\nA secret' },
      { flags: 32768 | 64 },
    );
    expect(textOf(withNotes)).toContain('**Notes**\n1. First, now longer\nand on two lines\n2. A secret');
    expect(takeFollowUps()).toHaveLength(0); // notes aren't posted

    const editForm = await click(who, control(sheet, /^Edit sheet$/));
    expect(editForm.type).toBe(MODAL);
    expect(editForm.data.custom_id).toBe('character:edit:sheet');
    takeFollowUps();
    const edited = await submit(who, editForm.data.custom_id, { name: 'Bramble the Bold', stats: 'str +3' });
    expect(edited.type).toBe(UPDATE);
    expect(takeFollowUps()[0].embeds[0].description).toContain('**Name:** Bramble → Bramble the Bold');
    expect(textOf(edited)).toMatch(/^Bramble the Bold\n[\s\S]*\*\*STR\*\* \+3/);
  });
});
