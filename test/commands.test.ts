import { describe, expect, it } from 'vitest';
import { createCharacter, getCharacter, updateCharacter } from '../src/db/characters.js';
import { startCampaign } from '../src/db/campaigns.js';
import { commands } from '../src/commands/index.js';
import { appEnv, autocomplete, choose, isPrivate, newChannel, run, takeFollowUps, textOf } from './helpers.js';

async function dwTable(user = 'u1') {
  const channel = newChannel();
  await run({ channel, user }, 'game', 'set', { game: 'dungeon-world' });
  return { channel, user };
}

describe('command definitions', () => {
  it('fit Discord’s limits on descriptions', () => {
    const walk = (opts: any[] = []): any[] => opts.flatMap((o) => [o, ...walk(o.options)]);
    for (const c of commands) {
      for (const o of [c.definition, ...walk(c.definition.options as any[])]) {
        expect(o.description.length, `${c.definition.name} ${o.name}: ${o.description}`).toBeLessThanOrEqual(100);
      }
    }
  });
});

describe('/game', () => {
  it('starts a campaign and reports it', async () => {
    const channel = newChannel();
    const set = await run({ channel }, 'game', 'set', { game: 'dungeon-world' });
    expect(textOf(set)).toMatch(/Now playing Dungeon World[\s\S]*str\+1 dex\+0 con-1 dam d4 hp 1/);
    const again = await run({ channel }, 'game', 'set', { game: 'dungeon-world' });
    expect(isPrivate(again)).toBe(true);
    const info = await run({ channel }, 'game', 'info');
    expect(textOf(info)).toMatch(/Characters in this campaign:\*\* 0[\s\S]*Basic Moves \(9\)/);
    expect(info.data.embeds[0].footer.text).toMatch(/CC-BY/);
  });

  it('explains how to start when no game is set', async () => {
    const res = await run({ channel: newChannel() }, 'move', undefined, { name: 'hack' });
    expect(isPrivate(res)).toBe(true);
    expect(textOf(res)).toMatch(/\/game set/);
  });
});

describe('character lifecycle', () => {
  it('creates, sets stats, shifts, rolls moves and shows the sheet', async () => {
    const who = await dwTable();

    expect(textOf(await run(who, 'stat', 'set', { values: 'str+1' }))).toMatch(/\/character new/);

    const created = await run(who, 'character', 'new', { name: 'Bambino' });
    expect(textOf(created)).toMatch(/^Bambino\n\*\*STR\*\* 0/);

    const set = await run(who, 'stat', 'set', { values: 'str+2 dam d8 hp 19 lvl 2' });
    expect(textOf(set)).toMatch(
      /^Bambino\n\*\*STR:\*\* 0 → \+2\n\*\*Damage:\*\* — → d8\n\*\*HP:\*\* 0 → 19\n\*\*Level:\*\* 1 → 2$/,
    );

    const shift = await run(who, 'stat', 'shift', { changes: 'hp-25 xp+3' });
    expect(textOf(shift)).toContain('**HP:** 19 → 0 (capped at 0)');
    expect(textOf(shift)).toContain('**XP:** 0 / 9 → 3 / 9');

    const bad = await run(who, 'stat', 'set', { values: 'dam d7' });
    expect(isPrivate(bad)).toBe(true);
    expect(textOf(bad)).toMatch(/one of d4/);

    const hack = await run(who, 'move', undefined, { name: 'hack-and-slash', bonus: '+1' });
    expect(textOf(hack)).toMatch(
      /^Bambino\nHack and Slash\nWhen you attack[\s\S]*2d6 \(\d, \d\) \+ STR \(2\) \+ 1 = \*\*\d+\*\*\n\*\*(10\+|7–9|6−)/,
    );

    const dam = await run(who, 'move', undefined, { name: 'dam' });
    expect(textOf(dam)).toMatch(/Roll Damage \(dam\)[\s\S]*DAM d8 \(\d\) = \*\*\d\*\*/);

    const roll = await run(who, 'roll', undefined, { dice: '1d4+str' });
    expect(textOf(roll)).toMatch(/^Bambino\n🎲 1d4\+str\n1d4 \(\d\) \+ STR \(2\)/);

    const sheet = await run(who, 'character', 'show');
    expect(isPrivate(sheet)).toBe(true);
    expect(textOf(sheet)).toContain('**XP:** 3 / 9');

    const shared = await run({ ...who, user: 'u2' }, 'character', 'show', { player: who.user, share: true });
    expect(isPrivate(shared)).toBe(false);
    expect(textOf(shared)).toMatch(/^Bambino/);

    expect(textOf(await run(who, 'character', 'new', { name: 'Other' }))).toMatch(/already have \*\*Bambino\*\*/);
    expect(textOf(await run(who, 'character', 'new', { name: 'Other', replace: true }))).toMatch(
      /^Other\n\*\*STR\*\* 0/,
    );
    expect(textOf(await run(who, 'character', 'rename', { name: 'Third' }))).toBe('**Other** is now **Third**.');
  });

  it('keeps characters per campaign and channel', async () => {
    const a = await dwTable();
    await run(a, 'character', 'new', { name: 'In A' });
    const b = await dwTable();
    expect(textOf(await run(b, 'character', 'show'))).toMatch(/don't have a Dungeon World character/);
  });

  it('keeps the old campaign when the game changes', async () => {
    const who = await dwTable();
    await run(who, 'character', 'new', { name: 'Keeper' });
    // Only one game exists in Phase 2, so switch by starting a fresh campaign directly.
    await startCampaign(appEnv().DB, who.channel, 'g1', 'dungeon-world');
    expect(textOf(await run(who, 'character', 'show'))).toMatch(/don't have/);
    const rows = await appEnv()
      .DB.prepare("SELECT COUNT(*) AS n FROM characters WHERE name = 'Keeper'")
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });
});

describe('/move', () => {
  it('adds an optional note to /stat changes', async () => {
    const who = await dwTable();
    await run(who, 'character', 'new', { name: 'X' });
    const res = await run(who, 'stat', 'shift', { changes: 'hp-3', note: 'orc axe' });
    expect(textOf(res)).toMatch(/HP:\*\* 0 → 0[\s\S]*\n\*orc axe\*$/);
  });

  it('shows text moves without rolling and asks for a stat on choose moves', async () => {
    const who = await dwTable();
    const text = await run(who, 'move', undefined, { name: 'end-of-session' });
    expect(textOf(text)).not.toContain('🎲');
    await run(who, 'character', 'new', { name: 'X' });
    const ask = await run(who, 'move', undefined, { name: 'defy-danger', bonus: '+1' });
    expect(isPrivate(ask)).toBe(true);
    expect(textOf(ask)).toBe('**Defy Danger**: which stat do you roll with?');
    const menu = ask.data.components[0].components[0];
    expect(menu.options.map((o: any) => o.value)).toEqual(['str', 'dex', 'con', 'int', 'wis', 'cha']);
    takeFollowUps();
    const picked = await choose(who, menu.custom_id, ['dex']);
    expect(picked.type).toBe(7);
    expect(picked.data.content).toBe('Rolled with +DEX.');
    const [roll] = takeFollowUps();
    expect(roll.flags).toBeUndefined();
    expect(roll.embeds[0].description).toMatch(/DEX \(0\) \+ 1/);
    expect(textOf(await run(who, 'move', undefined, { name: 'defy-danger', stat: 'dex' }))).toContain('DEX (0)');
  });

  it('autocompletes moves for the channel game and stats for choose moves', async () => {
    const who = await dwTable();
    const moves = await autocomplete(who, 'move', { name: 'hack' }, 'name');
    expect(moves[0]).toEqual({ name: 'Hack and Slash · Basic Moves', value: 'hack-and-slash' });
    const stats = await autocomplete(who, 'move', { name: 'defy-danger', stat: 'c' }, 'stat');
    expect(stats.map((s) => s.value)).toEqual(['con', 'cha']);
    expect(await autocomplete({ channel: newChannel() }, 'move', { name: 'x' }, 'name')).toEqual([]);
  });

  it('accepts a typed name that was not picked from autocomplete', async () => {
    const who = await dwTable();
    const noCharacter = await run(who, 'move', undefined, { name: 'discern' });
    expect(textOf(noCharacter)).toMatch(/Discern Realities[\s\S]*To roll this move, create a character/);
    expect(textOf(noCharacter)).not.toContain('🎲');
    expect(textOf(await run(who, 'move', undefined, { name: 'zzz' }))).toMatch(/no move matching/);
  });
});

describe('updateCharacter', () => {
  it('re-reads and retries when another write lands between read and write', async () => {
    const db = appEnv().DB;
    const campaign = await startCampaign(db, newChannel(), 'g1', 'dungeon-world');
    await createCharacter(db, campaign.id, 'u1', 'Racer', { hp: 10 });

    // A D1 wrapper whose first character UPDATE is preceded by a competing write.
    let raced = false;
    const racingDb = new Proxy(db, {
      get(target, key) {
        if (key !== 'prepare') return Reflect.get(target, key).bind(target);
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (raced || !sql.trimStart().startsWith('UPDATE characters SET name')) return stmt;
          raced = true;
          return {
            bind: (...args: unknown[]) => ({
              first: async () => {
                await target.prepare('UPDATE characters SET version = version + 1 WHERE id = ?').bind(args[3]).run();
                return stmt.bind(...args).first();
              },
            }),
          };
        };
      },
    });

    let attempts = 0;
    const updated = await updateCharacter(racingDb, campaign.id, 'u1', (c) => {
      attempts++;
      return { stats: { hp: (c.stats.hp as number) - 1 }, result: null };
    });
    expect(attempts).toBe(2);
    expect(updated?.after.stats.hp).toBe(9);
    expect((await getCharacter(db, campaign.id, 'u1'))?.stats.hp).toBe(9);
  });
});
