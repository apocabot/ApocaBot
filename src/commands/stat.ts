import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { applySet, applyShift, describeChange, parseAssignments, type Change } from '../engine/sheet.js';
import { requireTable } from './context.js';
import type { Command } from './types.js';

export const statCommand: Command = {
  definition: {
    name: 'stat',
    description: "Change your character's stats",
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'set',
        description: 'Set stats to values, e.g. str+1 dex-1 hp 19 dam d8',
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'values',
            description: 'Stats and values, e.g. str+1 dex-1 hp 19 dam d8',
            required: true,
            max_length: 300,
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'shift',
        description: 'Add to or subtract from stats, e.g. hp-5 xp+1',
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'changes',
            description: 'Stats and amounts, e.g. hp-5 xp+1',
            required: true,
            max_length: 300,
          },
        ],
      },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const { game, campaign } = await requireTable(interaction, env);
    const isSet = opts.subcommand === 'set';
    const assignments = parseAssignments(opts.string(isSet ? 'values' : 'changes') ?? '');

    const updated = await updateCharacter<Change[]>(env.DB, campaign.id, userId(interaction), (c) => {
      const applied = (isSet ? applySet : applyShift)(game, c.stats, assignments);
      return { stats: applied.values, result: applied.changes };
    });
    if (!updated)
      throw new UserError(
        `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`,
      );

    const { before, after, result: changes } = updated;
    return reply({
      author: { name: after.name },
      description: changes.map((c) => describeChange(game, c, before.stats, after.stats)).join('\n'),
      footer: { text: game.name },
    });
  },
};
