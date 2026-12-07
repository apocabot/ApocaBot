import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  type APIInteraction,
} from 'discord-api-types/v10';
import { buttonRow, customId } from '../discord/components.js';
import { parseOptions } from '../discord/options.js';
import { displayName, reply } from '../discord/util.js';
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
  type Term,
} from '../engine/dice.js';
import { statLookup } from '../engine/moves.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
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
          description: 'e.g. +1, +str, 1d8+2, 2d6-1+1d4 (default: 2d6)',
          max_length: 100,
          required: false,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    execute({ interaction, env }) {
      return runRoll(interaction, env, rng, parseOptions(interaction.data.options).string('dice') ?? '');
    },

    /** "Roll again": the clicker rolls the same expression (with their own stats). */
    button({ interaction, env, payload }) {
      return runRoll(interaction, env, rng, payload);
    },
  };
}

export async function runRoll(interaction: APIInteraction, env: AppEnv, rng: Rng, input: string) {
  let terms: Term[];
  try {
    terms = withDefaultDice(parseRoll(input));
  } catch (e) {
    if (e instanceof UserError) {
      throw new UserError(`${e.message}\nTry something like \`+1\`, \`+str\`, \`1d8+2\` or \`2d6-1+1d4\`.`);
    }
    throw e;
  }

  // Only look up the character when the expression uses stats; plain dice work anywhere.
  let who = displayName(interaction);
  let lookup: StatLookup = () => undefined;
  if (terms.some((t) => t.kind === 'stat')) {
    const table = await requireTable(interaction, env);
    const character = await requireMyCharacter(interaction, env, table);
    who = character.name;
    lookup = statLookup(table.game, character.stats);
  }

  const result = evaluateRoll(terms, rng, lookup);
  const expression = formatExpression(terms);
  const lines = [`${describeRoll(result)} = **${result.total}**`];
  if (result.outcome) lines.push(`**${OUTCOME_LABELS[result.outcome]}**`);
  const button = buttonRow('Roll again', customId('roll', 'again', expression));
  return reply(
    { author: { name: who }, title: `🎲 ${expression}`, description: lines.join('\n') },
    button ? { components: [button] } : {},
  );
}
