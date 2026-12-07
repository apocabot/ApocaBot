import { env } from 'cloudflare:test';
import { ApplicationCommandOptionType, InteractionType } from 'discord-api-types/v10';
import type { Game } from '../schema/game.schema.js';
import type { Rng } from '../src/engine/dice.js';
import { requireBindings } from '../src/env.js';
import { getGame } from '../src/games/index.js';
import { handleInteraction } from '../src/index.js';

export const appEnv = () => requireBindings(env);
export const dungeonWorld = (): Game => getGame('dungeon-world')!;

/** Returns the given values in order, then repeats the last one. */
export function fixedRng(...values: number[]): Rng {
  let i = 0;
  return { die: () => values[Math.min(i++, values.length - 1)]! };
}

type Value = string | number | boolean;
let nextChannel = 1000;
/** A fresh channel id so tests don't share campaigns. */
export const newChannel = () => String(nextChannel++);

interface Who {
  channel: string;
  user?: string;
  nick?: string;
}

function options(options: Record<string, Value>, focused?: string) {
  return Object.entries(options).map(([name, value]) => ({
    name,
    value,
    type:
      typeof value === 'boolean'
        ? ApplicationCommandOptionType.Boolean
        : typeof value === 'number'
          ? ApplicationCommandOptionType.Integer
          : ApplicationCommandOptionType.String,
    ...(name === focused ? { focused: true } : {}),
  }));
}

function base(who: Who) {
  const user = who.user ?? 'u1';
  return {
    id: '1',
    application_id: 'app',
    token: 't',
    version: 1,
    guild_id: 'g1',
    channel: { id: who.channel },
    channel_id: who.channel,
    member: { nick: who.nick ?? `nick-${user}`, user: { id: user, username: user, global_name: null } },
  };
}

function data(name: string, sub: string | undefined, opts: Record<string, Value>, focused?: string) {
  const list = options(opts, focused);
  return {
    type: 1,
    id: 'cmd',
    name,
    options: sub ? [{ type: ApplicationCommandOptionType.Subcommand, name: sub, options: list }] : list,
  };
}

/** Run "/name [sub] opts" and return the response JSON. */
export async function run(who: Who, name: string, sub?: string, opts: Record<string, Value> = {}): Promise<any> {
  const interaction = { ...base(who), type: InteractionType.ApplicationCommand, data: data(name, sub, opts) };
  return handleInteraction(interaction as any, appEnv());
}

export async function autocomplete(
  who: Who,
  name: string,
  opts: Record<string, Value>,
  focused: string,
): Promise<any[]> {
  const interaction = {
    ...base(who),
    type: InteractionType.ApplicationCommandAutocomplete,
    data: data(name, undefined, opts, focused),
  };
  const res: any = await handleInteraction(interaction as any, appEnv());
  return res.data.choices;
}

/**
 * The visible text of a response: embed title/description, plain content, or the text displays
 * of a Components V2 message (with "## " and "-# " heading marks removed).
 */
export function textOf(res: any): string {
  const e = res.data.embeds?.[0];
  if (e) return [e.author?.name, e.title, e.description].filter(Boolean).join('\n');
  if (res.data.components && res.data.flags & 32768) {
    const texts: string[] = [];
    const visit = (c: any) => {
      if (c.type === 10) texts.push(c.content);
      c.components?.forEach(visit);
    };
    res.data.components.forEach(visit);
    return texts.join('\n').replace(/^(#+|-#) /gm, '');
  }
  return res.data.content;
}

/** Every component in a Components V2 message, flattened (for finding buttons and selects). */
export function componentsOf(res: any): any[] {
  const out: any[] = [];
  const visit = (c: any) => {
    out.push(c);
    c.components?.forEach(visit);
    if (c.accessory) visit(c.accessory);
  };
  res.data.components?.forEach(visit);
  return out;
}

/** Follow-up messages sent since the last call (rolls posted from a sheet). */
const sentFollowUps: any[] = [];
export function takeFollowUps(): any[] {
  return sentFollowUps.splice(0);
}
const effects = { followUp: (data: unknown) => void sentFollowUps.push(data) };

export const isPrivate = (res: any) => ((res.data.flags ?? 0) & 64) === 64;

/** Click a button with the given custom_id. */
export async function click(who: Who, customId: string, message: object = {}): Promise<any> {
  const interaction = {
    ...base(who),
    type: InteractionType.MessageComponent,
    data: { component_type: 2, custom_id: customId },
    message: { id: 'm1', embeds: [], ...message },
  };
  return handleInteraction(interaction as any, appEnv(), effects);
}

/** Choose `values` in the select menu with the given custom_id. */
export async function choose(who: Who, customId: string, values: string[], message: object = {}): Promise<any> {
  const interaction = {
    ...base(who),
    type: InteractionType.MessageComponent,
    data: { component_type: 3, custom_id: customId, values },
    message: { id: 'm1', ...message },
  };
  return handleInteraction(interaction as any, appEnv(), effects);
}

/** Submit a modal as Discord sends it: Label components wrapping text inputs (or menus, for arrays). */
export async function submit(
  who: Who,
  customId: string,
  values: Record<string, string | string[]>,
  message?: object,
): Promise<any> {
  const interaction = {
    ...base(who),
    type: InteractionType.ModalSubmit,
    data: {
      custom_id: customId,
      components: Object.entries(values).map(([id, value]) => ({
        type: 18,
        component: Array.isArray(value) ? { type: 3, custom_id: id, values: value } : { type: 4, custom_id: id, value },
      })),
    },
    ...(message ? { message: { id: 'm1', ...message } } : {}),
  };
  return handleInteraction(interaction as any, appEnv(), effects);
}

/** The custom_id of the first button on a response, if any. */
export const buttonId = (res: any): string | undefined => res.data.components?.[0]?.components?.[0]?.custom_id;

/** A fresh Dungeon World table with a character for `user`. */
export async function dwTableWithCharacter(user = 'u1', name = 'Bambino') {
  const who = { channel: newChannel(), user };
  await run(who, 'game', 'set', { game: 'dungeon-world' });
  await run(who, 'character', 'new', { name });
  return who;
}

/** Run a specific Command object (e.g. one built with a fixed Rng) instead of the registered one. */
export async function runCommand(
  command: import('../src/commands/types.js').Command,
  who: Who,
  sub?: string,
  opts: Record<string, Value> = {},
): Promise<any> {
  const interaction = {
    ...base(who),
    type: InteractionType.ApplicationCommand,
    data: data(command.definition.name, sub, opts),
  };
  return command.execute({ interaction: interaction as any, env: appEnv() });
}

/** A fresh table for any game with a character for `user`. */
export async function tableWithCharacter(game: string, user = 'u1', name = 'Hero') {
  const who = { channel: newChannel(), user };
  await run(who, 'game', 'set', { game });
  await run(who, 'character', 'new', { name });
  return who;
}
