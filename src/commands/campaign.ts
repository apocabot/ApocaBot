/** /campaign: share one campaign (game, characters, custom moves) across several channels. */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  ChannelType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { campaignForChannel, channelsOf, countCharacters, linkChannel, unlinkChannel } from '../db/campaigns.js';
import { channelId, parseOptions } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { getGame } from '../games/index.js';
import { findTable } from './context.js';
import type { Command } from './types.js';

export const campaignCommand: Command = {
  definition: {
    name: 'campaign',
    description: 'Share a campaign across channels',
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'link',
        description: "Make this channel part of another channel's campaign",
        options: [
          {
            type: ApplicationCommandOptionType.Channel,
            name: 'channel',
            description: 'A channel already playing the campaign',
            required: true,
            channel_types: [
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.GuildVoice,
              ChannelType.PublicThread,
              ChannelType.PrivateThread,
              ChannelType.AnnouncementThread,
            ],
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'unlink',
        description: 'Stop playing in this channel (the campaign and characters are kept)',
      },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const here = channelId(interaction);
    const current = await findTable(interaction, env);

    if (opts.subcommand === 'unlink') {
      if (!current) return ephemeral("This channel isn't playing a game.");
      await unlinkChannel(env.DB, here);
      const others = (await channelsOf(env.DB, current.campaign.id)).length;
      return reply({
        description:
          `This channel no longer plays ${current.game.name}. ` +
          (others
            ? `The campaign continues in ${others} other channel${others === 1 ? '' : 's'}.`
            : 'The campaign and its characters are kept: `/game load` brings them back.'),
      });
    }

    const target = opts.id('channel') ?? '';
    if (target === here) throw new UserError('Pick a different channel to link to.');
    const campaign = await campaignForChannel(env.DB, target, undefined);
    if (!campaign) throw new UserError(`<#${target}> isn't playing a game. Start one there with \`/game set\`.`);
    if (campaign.guild_id === null) {
      throw new UserError(`Run any ApocaBot command in <#${target}> once, then try again.`);
    }
    if (campaign.guild_id !== interaction.guild_id)
      throw new UserError('You can only link channels in the same server.');
    if (current?.campaign.id === campaign.id) return ephemeral(`This channel is already part of that campaign.`);

    const leftBehind = current ? await countCharacters(env.DB, current.campaign.id) : 0;
    await linkChannel(env.DB, here, campaign.id);
    const game = getGame(campaign.game)!;
    const lines = [
      `This channel now shares the ${game.name} campaign with <#${target}>: same characters and custom moves.`,
    ];
    if (current && leftBehind) {
      lines.push(
        '',
        `This channel's previous ${current.game.name} campaign (${leftBehind} character${leftBehind === 1 ? '' : 's'}) is kept: \`/game load\` brings it back.`,
      );
    }
    return reply({ description: lines.join('\n') });
  },
};
