// Concurrency and edge cases found in the pre-cutover code review.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { getCharacter } from '../src/db/characters.js';
import { addItem, listItems, removeFound } from '../src/db/items.js';
import { customId } from '../src/discord/components.js';
import { getGame, matchStat, type Stat } from '../src/games/index.js';
import {
  appEnv,
  autocomplete,
  buttonId,
  click,
  isPrivate,
  newChannel,
  run,
  submit,
  tableWithCharacter,
  textOf,
} from './helpers.js';

async function parseCampaign(channel: string) {
  const row = await env
    .DB!.prepare('SELECT campaign_id FROM campaign_channels WHERE channel_id = ?')
    .bind(channel)
    .first<{ campaign_id: number }>();
  return { campaignId: row!.campaign_id };
}

const veil = getGame('the-veil')!;
const stateMove = veil.moves.find((m) => typeof m.roll === 'object' && 'choose' in m.roll)!;

describe('concurrent writes', () => {
  it('two simultaneous rolls both add a spike (The Veil)', async () => {
    const who = await tableWithCharacter('the-veil');
    await Promise.all([
      run(who, 'move', undefined, { name: stateMove.id, stat: 'mad' }),
      run(who, 'move', undefined, { name: stateMove.id, stat: 'mad' }),
    ]);
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/\*\*Mad\*\* 0 ••(?!•)/);
  });

  it('removing the same gear twice shifts the list only once', async () => {
    const who = await tableWithCharacter('dungeon-world');
    for (const text of ['A', 'B', 'C', 'D']) await run(who, 'gear', 'add', { text });
    const { campaignId } = await parseCampaign(who.channel);
    const character = (await getCharacter(appEnv().DB, campaignId, who.user!))!;
    const b = (await listItems(appEnv().DB, character.id, 'gear')).find((i) => i.text === 'B')!;
    await removeFound(appEnv().DB, character.id, 'gear', b);
    await expect(removeFound(appEnv().DB, character.id, 'gear', b)).rejects.toThrow(/just changed/);
    expect((await listItems(appEnv().DB, character.id, 'gear')).map((i) => `${i.position}${i.text}`)).toEqual([
      '1A',
      '2C',
      '3D',
    ]);
    // addItem still numbers after the last one.
    expect((await addItem(appEnv().DB, character.id, 'gear', 'E')).position).toBe(4);
  });
});

describe('/stat with character and shared stats', () => {
  it('changes nothing when a shared value is invalid (Masks)', async () => {
    const who = await tableWithCharacter('masks');
    const res = await run(who, 'stat', 'set', { values: 'danger+2 team -1' });
    expect(isPrivate(res)).toBe(true);
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/\*\*Danger\*\* 0/);
  });
});

describe('stat ids with underscores', () => {
  it('are found by their id', () => {
    const stat = { id: 'hx_bonus', label: 'Bonus', aliases: [], type: 'counter', default: 0 } as Stat;
    expect(matchStat([stat], 'hx_bonus')).toBe(stat);
  });
});

describe('/character edit form', () => {
  it('gives back what the player typed when it fails', async () => {
    const who = await tableWithCharacter('dungeon-world');
    const res = await submit(who, customId('character', 'edit'), { name: 'Hero', stats: 'str +2\nhp 1O' });
    expect(isPrivate(res)).toBe(true);
    expect(textOf(res)).toContain("Here's what you wrote");
    expect(textOf(res)).toContain('hp 1O');
  });
});

describe('/move with', () => {
  it('shows the move text with a hint when there is no character', async () => {
    const who = { channel: newChannel(), user: 'u1' };
    await run(who, 'game', 'set', { game: 'apocalypse-world' });
    const res = await run(who, 'move', undefined, { name: 'help-or-interfere', with: 'Lucky' });
    expect(textOf(res)).toContain('create a character with `/character new`');
  });

  it('keeps names typed with | through the "Roll again" button', async () => {
    const who = await tableWithCharacter('apocalypse-world');
    // Names are saved as plain text ("DocRook"), but typing "Doc|Rook" still finds the entry.
    await run(who, 'hx', 'set', { name: 'Doc|Rook', value: 2 });
    const res = await run(who, 'move', undefined, { name: 'help-or-interfere', with: 'Doc|Rook' });
    const again = textOf(await click(who, buttonId(res)!));
    expect(again).toMatch(/Hx with DocRook \(2\)/);
  });
});

describe('/move autocomplete', () => {
  it('still offers game moves when a campaign has many custom moves', async () => {
    const who = await tableWithCharacter('dungeon-world');
    const { campaignId } = await parseCampaign(who.channel);
    for (let i = 0; i < 30; i++) {
      await env
        .DB!.prepare(
          "INSERT INTO custom_moves (campaign_id, slug, name, roll, text, created_by) VALUES (?, ?, ?, '', 'x', 'u1')",
        )
        .bind(campaignId, `custom-${i}`, `Custom ${i}`)
        .run();
    }
    const choices = await autocomplete(who, 'move', { name: '' }, 'name');
    expect(choices).toHaveLength(25);
    expect(choices.filter((c) => !String(c.value).startsWith('custom:')).length).toBeGreaterThan(0);
  });
});
