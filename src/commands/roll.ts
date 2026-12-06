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
  RollError,
  withDefaultDice,
  type Rng,
} from '../engine/dice.js';
import { displayName, ephemeral, reply, stringOption } from '../discord/util.js';
import type { Command, CommandContext } from './types.js';

export function makeRollCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'roll',
      description: 'Roll dice. With no dice given, rolls 2d6.',
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'dice',
          description: 'e.g. +1, 1d8+2, 2d6-1+1d4',
          max_length: 100,
          required: false,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    execute({ interaction }: CommandContext) {
      const input = stringOption(interaction, 'dice') ?? '';
      try {
        const terms = withDefaultDice(parseRoll(input));
        // Character stats arrive in Phase 2; until then any stat name is unknown.
        const result = evaluateRoll(terms, rng, () => undefined);
        const lines = [`${describeRoll(result)} = **${result.total}**`];
        if (result.outcome) lines.push(`**${OUTCOME_LABELS[result.outcome]}**`);
        return reply({
          author: { name: displayName(interaction) },
          title: `🎲 ${formatExpression(terms)}`,
          description: lines.join('\n'),
        });
      } catch (e) {
        if (e instanceof RollError)
          return ephemeral(`${e.message}\nTry something like \`+1\`, \`1d8+2\` or \`2d6-1+1d4\`.`);
        throw e;
      }
    },
  };
}
