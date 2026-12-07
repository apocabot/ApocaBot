import { describe, expect, it } from 'vitest';
import {
  appEnv,
  choose,
  click,
  isPrivate,
  newChannel,
  run,
  tableWithCharacter,
  takeFollowUps,
  textOf,
} from './helpers.js';

const buttons = (res: any) => res.data.components[0].components.map((c: any) => [c.label, c.custom_id]);
const press = (who: any, res: any, label: string) => click(who, buttons(res).find(([l]: string[]) => l === label)![1]);

describe('switching games keeps campaigns, and /game load goes back', () => {
  it('asks before replacing a campaign with characters, and can cancel', async () => {
    const who = await tableWithCharacter('urban-shadows', 'u1', 'SpookyBoi');
    const ask = await run(who, 'game', 'set', { game: 'masks' });
    expect(isPrivate(ask)).toBe(true);
    expect(textOf(ask)).toContain('This channel is playing **Urban Shadows** (1 character)');
    expect(buttons(ask).map(([l]: string[]) => l)).toEqual(['Switch to Masks', 'Cancel']);
    expect((await press(who, ask, 'Cancel')).data.content).toBe('Cancelled. Nothing changed.');
    expect(textOf(await run(who, 'character', 'show'))).toContain('SpookyBoi');
  });

  it('starts without asking when there is nothing to lose or go back to', async () => {
    const who = { channel: newChannel(), user: 'u1' };
    await run(who, 'game', 'set', { game: 'masks' });
    // An empty campaign isn't worth asking about.
    expect(textOf(await run(who, 'game', 'set', { game: 'monsterhearts' }))).toContain('Now playing Monsterhearts');
  });

  it('switches, then continues the earlier campaign from /game set or /game load', async () => {
    const who = await tableWithCharacter('urban-shadows', 'u1', 'SpookyBoi');
    await run(who, 'stat', 'set', { values: 'blood+1' });
    takeFollowUps();
    const ask = await run(who, 'game', 'set', { game: 'masks' });
    const done = await press(who, ask, 'Switch to Masks');
    expect(done.data.content).toBe('Done.');
    const [posted] = takeFollowUps();
    expect(posted.flags).toBeUndefined(); // the table sees the switch
    expect(posted.embeds[0].description).toContain('`/game load` brings them back');
    await run(who, 'character', 'new', { name: 'Nova' });

    // /game set back to Urban Shadows offers to continue.
    const back = await run(who, 'game', 'set', { game: 'urban-shadows' });
    expect(textOf(back)).toContain('played **Urban Shadows** before, with SpookyBoi');
    expect(buttons(back).map(([l]: string[]) => l)).toEqual([
      'Continue that campaign',
      'Start a new campaign',
      'Cancel',
    ]);
    await press(who, back, 'Continue that campaign');
    expect(takeFollowUps()[0].embeds[0].description).toContain('earlier Urban Shadows campaign again, with SpookyBoi');
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/SpookyBoi[\s\S]*\*\*Blood\*\* \+1/);

    // /game load lists Masks (left just now), not the campaign the channel plays.
    const load = await run(who, 'game', 'load');
    expect(isPrivate(load)).toBe(true);
    const menu = load.data.components[0].components[0];
    expect(menu.options.map((o: any) => o.label)).toEqual(['Masks: Nova']);
    expect(menu.options[0].description).toMatch(/^Last played here \d{4}-\d{2}-\d{2}$/);
    await choose(who, menu.custom_id, [menu.options[0].value]);
    expect(textOf(await run(who, 'character', 'show'))).toContain('Nova');
    // A stale menu (the channel has switched since) does nothing.
    expect((await choose(who, menu.custom_id, [menu.options[0].value])).data.content).toMatch(/has changed since/);
  });

  it('only loads campaigns this channel may use', async () => {
    const who = await tableWithCharacter('masks');
    const elsewhere = await tableWithCharacter('monsterhearts');
    const theirs = (await appEnv()
      .DB.prepare('SELECT campaign_id FROM campaign_channels WHERE channel_id = ?')
      .bind(elsewhere.channel)
      .first<{ campaign_id: number }>())!.campaign_id;
    const id = (await appEnv()
      .DB.prepare('SELECT campaign_id FROM campaign_channels WHERE channel_id = ?')
      .bind(who.channel)
      .first<{ campaign_id: number }>())!.campaign_id;
    const res = await click(who, `game:load:${theirs}|${id}`);
    expect(textOf(res)).toMatch(/isn't available to this channel/);
    expect(textOf(await run(who, 'game', 'load'))).toMatch(/no earlier campaigns/);
  });

  it('finds campaigns left before history was kept, by server', async () => {
    const who = await tableWithCharacter('the-veil', 'u1', 'Kaito');
    const db = appEnv().DB;
    // As /game set did before channel_history: the channel just points at a new campaign.
    const row = await db
      .prepare("INSERT INTO campaigns (guild_id, game) VALUES ('g1', 'masks') RETURNING id")
      .first<{ id: number }>();
    await db
      .prepare('UPDATE campaign_channels SET campaign_id = ? WHERE channel_id = ?')
      .bind(row!.id, who.channel)
      .run();
    const load = await run(who, 'game', 'load');
    const option = load.data.components[0].components[0].options.find((o: any) => o.label === 'The Veil: Kaito');
    expect(option.description).toBe('An earlier campaign in this server');
    await choose(who, load.data.components[0].components[0].custom_id, [option.value]);
    expect(textOf(await run(who, 'character', 'show'))).toContain('Kaito');
  });

  it('remembers campaigns left by /campaign link and unlink', async () => {
    const home = await tableWithCharacter('dungeon-world', 'u1', 'Bramble');
    const other = await tableWithCharacter('masks', 'u2', 'Nova');
    await run(other, 'campaign', 'link', { channel: home.channel });
    expect(textOf(await run(other, 'campaign', 'unlink'))).toContain('continues in 1 other channel');
    const load = await run(other, 'game', 'load');
    const labels = load.data.components[0].components[0].options.map((o: any) => o.label);
    expect(labels.sort()).toEqual(['Dungeon World: Bramble', 'Masks: Nova']);
  });
});
