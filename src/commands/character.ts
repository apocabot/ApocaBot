import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { createCharacter, getCharacter, updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { defaultStats, renderSheet } from '../engine/sheet.js';
import { myCharacter, requireTable, statExample } from './context.js';
import type { Command } from './types.js';

const nameOption = {
  type: ApplicationCommandOptionType.String,
  name: 'name',
  description: "Your character's name",
  required: true,
  max_length: 80,
} as const;

export const characterCommand: Command = {
  definition: {
    name: 'character',
    description: 'Create or view character sheets',
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'new',
        description: 'Create your character for the game in this channel',
        options: [
          nameOption,
          {
            type: ApplicationCommandOptionType.Boolean,
            name: 'replace',
            description: 'Replace your existing character (resets their stats)',
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'show',
        description: 'Show a character sheet (only you see it unless you share it)',
        options: [
          { type: ApplicationCommandOptionType.User, name: 'player', description: 'Whose sheet (default: yours)' },
          { type: ApplicationCommandOptionType.Boolean, name: 'share', description: 'Post it for the whole channel' },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'rename',
        description: 'Rename your character',
        options: [nameOption],
      },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const table = await requireTable(interaction, env);
    const { game, campaign } = table;

    if (opts.subcommand === 'new') {
      const name = (opts.string('name') ?? '').trim();
      if (!name) throw new UserError('Give your character a name.');
      const existing = await myCharacter(interaction, env, table);
      if (existing && !opts.boolean('replace')) {
        return ephemeral(
          `You already have **${existing.name}** in this campaign. To start over, run \`/character new\` again with \`replace: True\`. That resets their stats.`,
        );
      }
      const character = await createCharacter(env.DB, campaign.id, userId(interaction), name, defaultStats(game));
      return reply({
        title: character.name,
        description: `${renderSheet(game, character.stats)}\n\nSet your stats with \`/stat set\`, for example \`${statExample(game)}\`.`,
        footer: { text: game.name },
      });
    }

    if (opts.subcommand === 'rename') {
      const name = (opts.string('name') ?? '').trim();
      if (!name) throw new UserError('Give your character a name.');
      const updated = await updateCharacter(env.DB, campaign.id, userId(interaction), () => ({ name, result: null }));
      if (!updated) throw new UserError("You don't have a character here yet. Create one with `/character new`.");
      return reply({ description: `**${updated.before.name}** is now **${updated.after.name}**.` });
    }

    // show
    const target = opts.user('player') ?? userId(interaction);
    const character = await getCharacter(env.DB, campaign.id, target);
    if (!character) {
      return ephemeral(
        target === userId(interaction)
          ? `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`
          : `<@${target}> doesn't have a character in this channel's campaign.`,
      );
    }
    return reply(
      { title: character.name, description: renderSheet(game, character.stats), footer: { text: game.name } },
      { private: !opts.boolean('share') },
    );
  },
};
