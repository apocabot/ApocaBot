import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatReport, migrate, toUnix } from '../scripts/lib/legacy-data.js';
import { ch, docs, user } from './fixtures/legacy-docs.js';
import { run, textOf } from './helpers.js';

describe('v1 data migration', () => {
  const { statements, report } = migrate(docs);

  beforeAll(async () => {
    for (const s of statements) await env.DB!.prepare(s).run();
  });

  it('counts what it migrated and why it skipped the rest', () => {
    expect(report).toMatchObject({ campaigns: 10, characters: 11, gear: 2, notes: 1, customMoves: 2 });
    expect(report.skipped).toEqual({
      'usage counter document': 1,
      'no channel ID (v1 stored the data in the wrong field)': 1,
      'no game set (or not a known game)': 1,
      'empty character (no name, default stats, nothing else)': 1,
      'duplicate channel (kept the most recent)': 1,
    });
    expect(report.adjusted).toMatchObject({
      'modifier above its maximum lowered to it': 1,
      'modifier below its minimum raised to it': 1,
      'track above its maximum lowered to it': 2,
      'dropped character TEAM (v1 kept a stray copy on the character)': 1,
      'dropped STRINGS (not a list of names)': 1,
      'merged duplicate strings names': 1,
      'custom move outcomes moved into its text (roll is not 2d6)': 1,
    });
    const text = formatReport(report);
    expect(text).toContain('| Campaigns (one per channel) | 10 |');
    expect(text).not.toContain(user(1));
    expect(text).not.toContain('Bramble');
  });

  it('keeps only recent channels with a retention cutoff', () => {
    const recent = migrate(docs, { since: toUnix('1700000000')! });
    expect(recent.report.campaigns).toBe(9);
    expect(recent.report.skipped['last updated before the retention cutoff']).toBe(2);
  });

  it('Dungeon World: stats, damage die, XP, gear, notes and custom moves', async () => {
    const who = { channel: ch(1), user: user(1) };
    const sheet = textOf(await run(who, 'character', 'show'));
    expect(sheet).toMatch(/^Bramble\n/);
    expect(sheet).toContain('+2');
    expect(sheet).toContain('d8');
    expect(sheet).toContain('4 / 9');
    expect(sheet).toContain('**Gear**\n1. Rope\n2. Lantern');
    expect(sheet).toContain('**Notes**\n1. Owes the innkeeper');

    const fen = textOf(await run({ channel: ch(1), user: user(2) }, 'character', 'show'));
    expect(fen).toMatch(/^Fen\n/);

    const list = textOf(await run(who, 'custom-move', 'list'));
    expect(list).toContain('**Fly High** (roll 2d6+wis)');
    expect(list).toContain('**Old Lore**');
    const fly = textOf(await run(who, 'move', undefined, { name: 'custom:fly-high' }));
    expect(fly).toMatch(/you soar|you wobble|you fall/);
    const lore = textOf(await run(who, 'move', undefined, { name: 'custom:old-lore' }));
    expect(lore).toContain('**7–9:** it is mostly true.');
    expect(lore).not.toContain('undefined');
  });

  it('Masks: labels in range, conditions, Potential, Influence, Team and the on-miss option', async () => {
    const who = { channel: ch(2), user: user(1) };
    const sheet = textOf(await run(who, 'character', 'show'));
    expect(sheet).toMatch(/Danger\** \+3/);
    expect(sheet).toMatch(/Mundane\** -2/);
    expect(sheet).toContain('Angry, Insecure');
    expect(sheet).toContain('5 / 5');
    expect(sheet).toContain('Captain Bold');
    expect(sheet).toMatch(/Team \(shared\):\** 3/);
    expect(textOf(await run(who, 'game', 'info'))).toMatch(/Potential on a miss\W+on/i);
  });

  it('Apocalypse World: harm clock, capped experience and Hx', async () => {
    const sheet = textOf(await run({ channel: ch(3), user: user(1) }, 'character', 'show'));
    expect(sheet).toContain("It's 10 o'clock. This is serious.");
    expect(sheet).toContain('5 / 5');
    expect(sheet).toContain('Marrow +2');
    expect(sheet).toContain('Dremmer -1');
  });

  it('Monsterhearts: free-text conditions and Strings', async () => {
    const sheet = textOf(await run({ channel: ch(4), user: user(1) }, 'character', 'show'));
    expect(sheet).toContain('scared of the dark');
    expect(sheet).toContain('Ash (2)');
    expect(sheet).not.toContain('Moth');
  });

  it('The Veil: states, spikes, the spiked state, Giri and Prep', async () => {
    const sheet = textOf(await run({ channel: ch(5), user: user(1) }, 'character', 'show'));
    expect(sheet).toContain('+2 ••••• (spiked)');
    expect(sheet).toContain('0 •');
    expect(sheet).toContain('Sato +1');
    expect(sheet).toMatch(/Prep \(shared\):\** 2/);
  });

  it('Urban Shadows: faction marks and Debts on both sides', async () => {
    const sheet = textOf(await run({ channel: ch(6), user: user(1) }, 'character', 'show'));
    expect(sheet).toContain('**Faction marks:** Night');
    expect(sheet).toContain('Lou (2)');
    expect(sheet).toContain('Marta (1)');
    expect(sheet).toContain('2 / 5');
  });

  it('The Sprawl and Uncharted Worlds: midnight harm, Links and v1 short stat names', async () => {
    const sprawl = textOf(await run({ channel: ch(7), user: user(1) }, 'character', 'show'));
    expect(sprawl).toContain("It's 00:00.");
    expect(sprawl).toContain('Fixer +1');
    const uw = textOf(await run({ channel: ch(8), user: user(1) }, 'character', 'show'));
    expect(uw).toMatch(/Expertise\** \+2/);
  });

  it('fills in the server on first use, like any v1 campaign', async () => {
    await run({ channel: ch(12), user: user(1) }, 'character', 'show');
    const row = await env
      .DB!.prepare(
        'SELECT guild_id FROM campaigns c JOIN campaign_channels cc ON cc.campaign_id = c.id WHERE channel_id = ?',
      )
      .bind(ch(12))
      .first<{ guild_id: string }>();
    expect(row?.guild_id).toBe('g1');
  });
});
