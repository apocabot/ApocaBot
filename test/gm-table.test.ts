import { InteractionType } from 'discord-api-types/v10';
import { describe, expect, it } from 'vitest';
import { handleInteraction } from '../src/index.js';
import {
  appEnv,
  click,
  componentsOf,
  isPrivate,
  newChannel,
  run,
  tableWithCharacter,
  takeFollowUps,
  textOf,
} from './helpers.js';

const buttons = (res: any) => res.data.components[0].components.map((c: any) => [c.label, c.custom_id]);
const press = (who: any, res: any, label: string) => click(who, buttons(res).find(([l]: string[]) => l === label)![1]);

describe('/game table', () => {
  it("shows every character's name, player and stats, privately unless shared", async () => {
    const who = await tableWithCharacter('masks', 'u1', 'Nova');
    const other = { ...who, user: 'u2' };
    await run(other, 'character', 'new', { name: 'Bulwark' });
    await run(other, 'mark', undefined, { what: 'afraid' });
    await run(who, 'stat', 'set', { values: 'danger+2' });
    takeFollowUps();

    const res = await run({ ...who, user: 'u3' }, 'game', 'table'); // anyone can look
    expect(isPrivate(res)).toBe(true);
    const text = textOf(res);
    expect(text).toContain('Masks');
    expect(text).toMatch(/Bulwark <@u2>[\s\S]*Afraid/);
    expect(text).toMatch(/Nova <@u1>[\s\S]*\*\*Danger\*\* \+2/);
    expect(text.indexOf('Bulwark')).toBeLessThan(text.indexOf('Nova')); // alphabetical
    expect(text).toContain('Team (shared)');
    expect(res.data.allowed_mentions).toEqual({ parse: [] }); // mentions show names but never ping

    const shared = await run(who, 'game', 'table', { share: true });
    expect(isPrivate(shared)).toBe(false);
    expect(shared.data.flags & 32768).toBe(32768); // still Components V2
  });

  it('leaves out gear and notes', async () => {
    const who = await tableWithCharacter('dungeon-world', 'u1', 'Bambino');
    await run(who, 'gear', 'add', { text: 'Rope' });
    await run(who, 'notes', 'add', { text: 'Secretly a dragon' });
    expect(textOf(await run(who, 'character', 'show'))).toContain('Rope'); // they were added
    const text = textOf(await run(who, 'game', 'table'));
    expect(text).toContain('Bambino');
    expect(text).not.toContain('Rope');
    expect(text).not.toContain('dragon');
  });

  it('says so when there are no characters, or no game', async () => {
    const who = { channel: newChannel(), user: 'u1' };
    expect((await run(who, 'game', 'table')).data.content).toContain("isn't playing a game yet");
    await run(who, 'game', 'set', { game: 'dungeon-world' });
    expect(textOf(await run(who, 'game', 'table'))).toContain('No characters yet');
  });

  it("stays within Discord's limits with a big table, naming the characters that don't fit", async () => {
    const who = { channel: newChannel(), user: 'u0' };
    await run(who, 'game', 'set', { game: 'urban-shadows' });
    for (let i = 0; i < 30; i++) {
      await run({ ...who, user: `p${i}` }, 'character', 'new', { name: `Character ${String(i).padStart(2, '0')}` });
    }
    const res = await run(who, 'game', 'table');
    const text = textOf(res);
    expect(text.length).toBeLessThan(4000);
    expect(componentsOf(res).length).toBeLessThanOrEqual(40);
    expect(text).toContain('Character 00');
    expect(text).toMatch(/Also playing: [^\n]*Character 29/);
  });

  it('stays under the text limit with long names, shortening the list of the rest', async () => {
    const who = { channel: newChannel(), user: 'u0' };
    await run(who, 'game', 'set', { game: 'urban-shadows' });
    for (let i = 0; i < 25; i++) {
      const name = `${String(i).padStart(2, '0')} ${'Very Long Character Name '.repeat(4)}`.slice(0, 80);
      await run({ ...who, user: `p${i}` }, 'character', 'new', { name });
      await run({ ...who, user: `p${i}` }, 'mark', undefined, { what: 'Night' });
    }
    const res = await run(who, 'game', 'table');
    const raw = componentsOf(res)
      .filter((c) => c.type === 10)
      .reduce((n, c) => n + c.content.length, 0);
    expect(raw).toBeLessThanOrEqual(3900);
    expect(componentsOf(res).length).toBeLessThanOrEqual(40);
    expect(textOf(res)).toMatch(/Also playing: .* and \d+ more\. See them/);
  });
});

describe('/game gm', () => {
  it('needs a game', async () => {
    const res = await run({ channel: newChannel(), user: 'u1' }, 'game', 'gm', { player: 'gm1' });
    expect(res.data.content).toContain("isn't playing a game yet");
  });

  it('records the GM and shows them in /game info and /game table, without needing a character', async () => {
    const who = await tableWithCharacter('dungeon-world', 'u1', 'Bambino');
    expect((await run(who, 'game', 'gm')).data.content).toContain('no GM recorded');

    const set = await run(who, 'game', 'gm', { player: 'gm1' });
    expect(isPrivate(set)).toBe(false);
    expect(textOf(set)).toContain('<@gm1> runs this Dungeon World campaign');
    expect((await run(who, 'game', 'gm')).data.content).toContain('<@gm1> runs this campaign');
    expect((await run(who, 'game', 'gm', { player: 'gm1' })).data.content).toContain('already');

    expect(textOf(await run(who, 'game', 'info'))).toContain('**GM:** <@gm1>');
    const table = textOf(await run({ ...who, user: 'gm1' }, 'game', 'table'));
    expect(table).toMatch(/Dungeon World\n\*\*GM:\*\* <@gm1>/);

    expect((await run(who, 'game', 'gm', { player: 'gm2', clear: true })).data.content).toContain('not both');
    expect(textOf(await run(who, 'game', 'gm', { clear: true }))).toContain('<@gm1> is no longer');
    expect(textOf(await run(who, 'game', 'info'))).not.toContain('GM:');
    expect((await run(who, 'game', 'gm', { clear: true })).data.content).toContain('no GM recorded');
  });

  it('refuses a bot', async () => {
    const who = await tableWithCharacter('dungeon-world');
    const interaction = {
      id: '1',
      application_id: 'app',
      token: 't',
      version: 1,
      guild_id: 'g1',
      channel: { id: who.channel },
      channel_id: who.channel,
      member: { user: { id: 'u1', username: 'u1', global_name: null } },
      type: InteractionType.ApplicationCommand,
      data: {
        type: 1,
        id: 'cmd',
        name: 'game',
        options: [{ type: 1, name: 'gm', options: [{ type: 6, name: 'player', value: 'b1' }] }],
        resolved: { users: { b1: { id: 'b1', username: 'bot', bot: true } } },
      },
    };
    const res: any = await handleInteraction(interaction as any, appEnv());
    expect(res.data.content).toContain("A bot can't be the GM");
  });

  it('stays with its campaign when the channel switches away and back', async () => {
    const who = await tableWithCharacter('urban-shadows', 'u1', 'SpookyBoi');
    await run(who, 'game', 'gm', { player: 'gm1' });
    await press(who, await run(who, 'game', 'set', { game: 'masks' }), 'Switch to Masks');
    const started = takeFollowUps()[0].embeds[0].description;
    expect(started).toContain('`/game gm player:@you`');
    expect(textOf(await run(who, 'game', 'info'))).not.toContain('GM:');
    await run(who, 'character', 'new', { name: 'Nova' });

    const back = await run(who, 'game', 'set', { game: 'urban-shadows' });
    expect(textOf(back)).toContain('with SpookyBoi, GM <@gm1>');
    await press(who, back, 'Continue that campaign');
    expect(takeFollowUps()[0].embeds[0].description).toContain('**GM:** <@gm1>');
    expect(textOf(await run(who, 'game', 'info'))).toContain('**GM:** <@gm1>');
  });
});
