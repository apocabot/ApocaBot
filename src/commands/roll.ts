import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import {
  cryptoRng,
  describeRoll,
  evaluateRoll,
  formatExpression,
  OUTCOME_LABELS,
  parseRoll,
  withDefaultDice,
  type Rng,
  type StatLookup,
} from '../engine/dice.js';
import { statValue } from '../engine/sheet.js';
import { parseOptions } from '../discord/options.js';
import { displayName, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { findStat } from '../games/index.js';
import { requireMyCharacter, requireTable } from './context.js';
import type { Command } from './types.js';

export function makeRollCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'roll',
      description: 'Roll dice. With no dice given, rolls 2d6.',
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'dice',
          description: 'e.g. +1, +str, 1d8+2, 2d6-1+1d4',
          max_length: 100,
          required: false,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    async execute({ interaction, env }) {
      const input = parseOptions(interaction.data.options).string('dice') ?? '';
      let terms;
      try {
        terms = withDefaultDice(parseRoll(input));
      } catch (e) {
        if (e instanceof UserError)
          throw new UserError(`${e.message}\nTry something like \`+1\`, \`+str\`, \`1d8+2\` or \`2d6-1+1d4\`.`);
        throw e;
      }

      // Only look up the character when the expression uses stats; plain dice work anywhere.
      let who = displayName(interaction);
      let lookup: StatLookup = () => undefined;
      if (terms.some((t) => t.kind === 'stat')) {
        const table = await requireTable(interaction, env);
        const character = await requireMyCharacter(interaction, env, table);
        who = character.name;
        lookup = (name) => {
          const stat = findStat(table.game, name);
          if (!stat)
            throw new UserError(
              `${table.game.name} has no stat \`${name}\`. Its stats are: ${table.game.stats.map((s) => s.id).join(', ')}.`,
            );
          const value = statValue(table.game, character.stats, stat.id);
          if (value === undefined) throw new UserError(`Your ${stat.label} isn't set yet. Set it with \`/stat set\`.`);
          return value;
        };
      }

      const result = evaluateRoll(terms, rng, lookup);
      const lines = [`${describeRoll(result)} = **${result.total}**`];
      if (result.outcome) lines.push(`**${OUTCOME_LABELS[result.outcome]}**`);
      return reply({ author: { name: who }, title: `🎲 ${formatExpression(terms)}`, description: lines.join('\n') });
    },
  };
}
