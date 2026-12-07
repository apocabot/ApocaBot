import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { plainName, plainText } from '../src/engine/text.js';
import { componentsOf, newChannel, run, tableWithCharacter, textOf } from './helpers.js';

const HOSTILE = '**<@123>** [GM](https://evil.example) `x` __u__ ~~s~~ ||spoiler|| \\o/';

describe('plainName', () => {
  it('takes out formatting, mentions and links', () => {
    expect(plainName(HOSTILE, 80)).toBe('@someone GM (evil.example) x u s spoiler o/');
    expect(plainName('<@&9> and <#8> and <:smile:7> and </roll:6>', 80)).toBe(
      '@role and #channel and :smile: and /roll',
    );
    expect(plainName('Bob_the_Builder', 80)).toBe('Bob the Builder');
    expect(plainName('<3 Lover -> Ex', 80)).toBe('<3 Lover -> Ex');
    expect(plainName('> Quote', 80)).toBe('Quote');
    expect(['# Big', '-# Small', '- Item', '1. First'].map((n) => plainName(n, 80))).toEqual([
      'Big',
      'Small',
      'Item',
      'First',
    ]);
  });

  it('removes invisible and control characters, joins lines, trims and limits the length', () => {
    expect(plainName('  A\u200bb\u202ec\u0007\nd\t e  ', 80)).toBe('Abc d e');
    expect(plainName('x'.repeat(100), 80)).toHaveLength(80);
    expect(plainName('***', 80)).toBe('');
  });

  it('keeps ordinary punctuation, accents and emoji (with joiners)', () => {
    const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
    expect(plainName(`Jean-Luc O'Brien #4, Zoë ${family}!`, 80)).toBe(`Jean-Luc O'Brien #4, Zoë ${family}!`);
  });

  it('is idempotent', () => {
    const once = plainName(HOSTILE, 80);
    expect(plainName(once, 80)).toBe(once);
  });
});

describe('plainText', () => {
  it('keeps emphasis, lists and line breaks', () => {
    const text = '**Rope** (50 ft)\n- *two* torches\n\nSecond note';
    expect(plainText(text)).toBe(text);
  });

  it('takes out mentions, masked links, headings and code fences', () => {
    expect(plainText('# Huge\n-# small\nHi <@1>, see [this](<https://x.example>)\n```')).toBe(
      "Huge\nsmall\nHi @someone, see this (https://x.example)\n'''",
    );
    expect(plainText('[https://x.example](https://x.example)')).toBe('https://x.example');
  });

  it('shrinks runs of blank lines and trims', () => {
    expect(plainText('\n\n a\r\n\r\n\r\n\r\nb  \n\n')).toBe('a\n\nb');
    expect(plainText(plainText(HOSTILE))).toBe(plainText(HOSTILE));
  });
});

describe('player text is plain when saved and when shown', () => {
  it('cleans a character name on /character new, rename and the edit form, and refuses an empty one', async () => {
    const who = { channel: newChannel(), user: 'u1' };
    await run(who, 'game', 'set', { game: 'dungeon-world' });
    expect(textOf(await run(who, 'character', 'new', { name: '**Bambino** <@2>' }))).toContain('Bambino @someone');
    expect(textOf(await run(who, 'character', 'rename', { name: '# _Bam_' }))).toContain('is now **Bam**');
    const empty = await run(who, 'character', 'rename', { name: '***' });
    expect(empty.data.content).toContain('with some letters or numbers');
  });

  it('shows names saved before cleaning (or by v1) as plain text', async () => {
    const who = await tableWithCharacter('masks', 'u1', 'Nova');
    await env
      .DB!.prepare(
        "UPDATE characters SET name = ? WHERE user_id = 'u1' AND campaign_id = (SELECT campaign_id FROM campaign_channels WHERE channel_id = ?)",
      )
      .bind('**Nova** <@999>', who.channel)
      .run();
    const table = await run(who, 'game', 'table');
    const heading = componentsOf(table).find((c) => c.type === 10 && c.content.startsWith('### '));
    expect(heading.content).toMatch(/^### Nova @someone <@u1>\n/);
  });

  it('cleans gear and notes but keeps emphasis', async () => {
    const who = await tableWithCharacter('dungeon-world');
    await run(who, 'gear', 'add', { text: '# **Rope** from [shop](https://s.example) for <@5>' });
    const list = textOf(await run(who, 'gear', 'list'));
    expect(list).toContain('1. **Rope** from shop (https://s.example) for @someone');
    expect(textOf(await run(who, 'notes', 'add', { text: '```' }))).not.toContain('empty');
    expect((await run(who, 'notes', 'add', { text: '\u200b' })).data.content).toContain('empty');
  });

  it('cleans custom move names and text', async () => {
    const { submit } = await import('./helpers.js');
    const who = await tableWithCharacter('dungeon-world');
    await submit(who, 'custom-move:create:', {
      name: '**Big** <@1> Move',
      roll: '+str',
      text: '## When you [do it](https://x.example)',
      outcomes: '',
    });
    const list = textOf(await run(who, 'custom-move', 'list'));
    expect(list).toContain('**Big @someone Move**');
    const shown = textOf(await run(who, 'move', undefined, { name: 'custom:big-someone-move' }));
    expect(shown).toContain('When you do it (https://x.example)');
  });

  it('cleans conditions and relationship names', async () => {
    const who = await tableWithCharacter('monsterhearts');
    await run(who, 'mark', undefined, { what: '__Scared__ of <@1>' });
    expect(textOf(await run(who, 'character', 'show'))).toContain('**Conditions:** Scared of @someone');
    expect(textOf(await run(who, 'clear', undefined, { what: '__Scared__ of <@1>' }))).toContain('Cleared');
    await run(who, 'strings', 'gain', { name: '**Rook** <@1>' });
    expect(textOf(await run(who, 'strings', 'list'))).toContain('Rook @someone (1)');
    // Typing the name with formatting still finds the entry.
    expect(textOf(await run(who, 'strings', 'gain', { name: 'Rook <@1>' }))).toContain('Rook @someone:** 1 → 2');
  });
});
