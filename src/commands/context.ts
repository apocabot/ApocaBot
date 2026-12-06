import type { APIInteraction } from 'discord-api-types/v10';
import { campaignForChannel, type Campaign } from '../db/campaigns.js';
import { getCharacter, type Character } from '../db/characters.js';
import { channelId, userId } from '../discord/options.js';
import { displayName } from '../discord/util.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { getGame, type Game } from '../games/index.js';

export interface Table {
  campaign: Campaign;
  game: Game;
}

/** The campaign and game for the interaction's channel, or null if none is set. */
export async function findTable(interaction: APIInteraction, env: AppEnv): Promise<Table | null> {
  const campaign = await campaignForChannel(env.DB, channelId(interaction), interaction.guild_id);
  if (!campaign) return null;
  const game = getGame(campaign.game);
  if (!game) throw new Error(`Campaign ${campaign.id} plays unknown game "${campaign.game}"`);
  return { campaign, game };
}

export async function requireTable(interaction: APIInteraction, env: AppEnv): Promise<Table> {
  const table = await findTable(interaction, env);
  if (!table) throw new UserError("This channel isn't playing a game yet. Pick one with `/game set`.");
  return table;
}

export function myCharacter(interaction: APIInteraction, env: AppEnv, table: Table): Promise<Character | null> {
  return getCharacter(env.DB, table.campaign.id, userId(interaction));
}

export async function requireMyCharacter(interaction: APIInteraction, env: AppEnv, table: Table): Promise<Character> {
  const character = await myCharacter(interaction, env, table);
  if (!character) {
    throw new UserError(
      `You don't have a ${table.game.name} character in this channel yet. Create one with \`/character new\`.`,
    );
  }
  return character;
}

/** Character name if they have one, else their Discord display name. */
export function speaker(interaction: APIInteraction, character: Character | null | undefined): string {
  return character?.name || displayName(interaction);
}

/** An example /stat set input for this game, e.g. "str+1 dex+0 con-1 hp 10 dam d8". */
export function statExample(game: Game): string {
  const mods = game.stats.filter((s) => s.type === 'modifier').slice(0, 3);
  const others = game.stats.filter((s) => s.type === 'counter' || s.type === 'die' || s.type === 'track').slice(0, 2);
  return [
    ...mods.map((s, i) => `${s.id}${['+1', '+0', '-1'][i]}`),
    ...others.map((s) => (s.type === 'die' ? `${s.id} ${s.choices[0]}` : `${s.id} ${Math.max(s.default, 1)}`)),
  ].join(' ');
}
