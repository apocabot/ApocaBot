import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { channelsOf, countCharacters, startCampaign } from '../db/campaigns.js';
import { channelId, parseOptions } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { allGames, getGame } from '../games/index.js';
import { findTable, statExample } from './context.js';
import type { Command } from './types.js';

export const gameCommand: Command = {
  definition: {
    name: 'game',
    description: 'Choose or show the game this channel is playing',
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'set',
        description: 'Start a campaign of a game in this channel',
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'game',
            description: 'The game to play',
            required: true,
            choices: allGames.map((g) => ({ name: g.name, value: g.id })),
          },
        ],
      },
      { type: ApplicationCommandOptionType.Subcommand, name: 'info', description: 'Show what this channel is playing' },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const table = await findTable(interaction, env);

    if (opts.subcommand === 'set') {
      const game = getGame(opts.string('game') ?? '');
      if (!game) throw new UserError('Pick one of the listed games.');
      if (table?.game.id === game.id) return ephemeral(`This channel is already playing ${game.name}.`);

      const previousCharacters = table ? await countCharacters(env.DB, table.campaign.id) : 0;
      await startCampaign(env.DB, channelId(interaction), interaction.guild_id ?? null, game.id);
      const lines = [
        'Everyone playing:',
        '1. Create your character with `/character new`.',
        `2. Set your stats with \`/stat set\`, for example \`${statExample(game)}\`.`,
        '3. Look up and roll moves with `/move`.',
      ];
      if (table && previousCharacters > 0) {
        lines.push(
          '',
          `The previous ${table.game.name} campaign and its ${plural(previousCharacters, 'character')} are saved, but this channel no longer uses them.`,
        );
      }
      return reply({
        title: `Now playing ${game.name}`,
        description: lines.join('\n'),
        ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
      });
    }

    // info
    if (!table) {
      return ephemeral(
        `This channel isn't playing a game yet. Pick one with \`/game set\`. Available: ${allGames.map((g) => g.name).join(', ')}.`,
      );
    }
    const { game, campaign } = table;
    const categories = game.categories.map((c) => {
      const n = game.moves.filter((m) => m.category === c.id).length;
      return `• ${c.name} (${n})`;
    });
    return reply(
      {
        title: game.name,
        description: [
          `**Characters in this campaign:** ${await countCharacters(env.DB, campaign.id)}`,
          ...(await linkedChannels(env.DB, campaign.id)),
          '',
          '**Moves** (look them up with `/move`):',
          ...categories,
        ].join('\n'),
        ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
        ...(game.credits ? { footer: { text: game.credits } } : {}),
      },
      { private: true },
    );
  },
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

async function linkedChannels(db: D1Database, campaignId: number): Promise<string[]> {
  const channels = await channelsOf(db, campaignId);
  return channels.length > 1 ? [`**Channels:** ${channels.map((c) => `<#${c}>`).join(', ')}`] : [];
}
