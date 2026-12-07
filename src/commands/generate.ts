/** /generate: random NPCs, drones, weapons... for games that have generators (The Sprawl, The Veil). */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { buttonRow, customId } from '../discord/components.js';
import { parseOptions } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { cryptoRng, type Rng } from '../engine/dice.js';
import { generate } from '../engine/generate.js';
import { UserError } from '../errors.js';
import { generatorsFor } from '../games/index.js';
import { findTable, requireTable } from './context.js';
import type { Command } from './types.js';
import type { APIInteraction } from 'discord-api-types/v10';
import type { AppEnv } from '../env.js';

export function makeGenerateCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'generate',
      description: 'Random NPCs, drones, weapons and more (games that have them)',
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'what',
          description: 'What to generate',
          required: true,
          autocomplete: true,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'kind',
          description: 'For some things, e.g. drone size (default: random)',
          autocomplete: true,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      return run(interaction, env, rng, opts.string('what') ?? '', opts.string('kind'));
    },

    button({ interaction, env, payload }) {
      const [what = '', kind] = payload.split('|');
      return run(interaction, env, rng, what, kind || undefined);
    },

    async autocomplete({ interaction, env }) {
      const table = await findTable(interaction, env);
      const set = table && generatorsFor(table.game);
      if (!set) return [];
      const opts = parseOptions(interaction.data.options);
      const typed = (opts.string(opts.focused ?? '') ?? '').toLowerCase();
      if (opts.focused === 'kind') {
        const g = set.generators.find((x) => x.id === opts.string('what'));
        return Object.keys(g?.variants ?? {})
          .filter((v) => v.includes(typed))
          .map((v) => ({ name: v, value: v }));
      }
      return set.generators
        .filter((g) => g.name.toLowerCase().includes(typed))
        .map((g) => ({ name: g.name, value: g.id }));
    },
  };
}

async function run(interaction: APIInteraction, env: AppEnv, rng: Rng, what: string, kind: string | undefined) {
  const { game } = await requireTable(interaction, env);
  const set = generatorsFor(game);
  if (!set) throw new UserError(`${game.name} has no random generators.`);
  const t = what.trim().toLowerCase();
  const generator = set.generators.find((g) => g.id === t || g.name.toLowerCase() === t);
  if (!generator) throw new UserError(`I can generate: ${set.generators.map((g) => g.name).join(', ')}.`);
  const variant = kind?.trim().toLowerCase();
  const text = generate(set, generator, variant, rng);
  const again = buttonRow('Another', customId('generate', 'again', [generator.id, variant ?? ''].join('|')));
  return reply(
    {
      title: `Random ${generator.name.toLowerCase()}${variant ? ` (${variant})` : ''}`,
      description: text,
      ...(set.credits ? { footer: { text: set.credits } } : {}),
    },
    again ? { components: [again] } : {},
  );
}
