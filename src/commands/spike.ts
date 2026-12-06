/** /spike: set a state's spikes by hand (The Veil). Rolling a state through /move adds them automatically. */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { isState, MAX_SPIKES, setSpikes, spikeMarker } from '../engine/spikes.js';
import { UserError } from '../errors.js';
import { findStat } from '../games/index.js';
import { findTable, requireTable } from './context.js';
import type { Command } from './types.js';

export const spikeCommand: Command = {
  definition: {
    name: 'spike',
    description: "Set an emotional state's spikes (The Veil)",
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: 'state',
        description: 'Which state',
        required: true,
        autocomplete: true,
      },
      {
        type: ApplicationCommandOptionType.Integer,
        name: 'spikes',
        description: `0 to ${MAX_SPIKES}; ${MAX_SPIKES} spikes the state, 0 alleviates it`,
        required: true,
        min_value: 0,
        max_value: MAX_SPIKES,
      },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const { game, campaign } = await requireTable(interaction, env);
    if (!game.features.includes('spikes')) throw new UserError(`${game.name} doesn't use spikes.`);
    const stat = findStat(game, opts.string('state') ?? '');
    if (!stat || !isState(game, stat.id)) throw new UserError('Pick one of the emotional states.');
    const updated = await updateCharacter(env.DB, campaign.id, userId(interaction), (c) => ({
      features: { ...c.features, spikes: setSpikes(c.features.spikes, stat.id, opts.integer('spikes') ?? 0) },
      result: null,
    }));
    if (!updated) throw new UserError('You need a character first. Create one with `/character new`.');
    const marker = spikeMarker(updated.after.features.spikes, stat.id) || ' (no spikes)';
    return reply({
      author: { name: updated.after.name },
      description: `**${stat.label}:**${marker}`,
      footer: { text: game.name },
    });
  },

  async autocomplete({ interaction, env }) {
    const table = await findTable(interaction, env);
    if (!table) return [];
    const typed = (parseOptions(interaction.data.options).string('state') ?? '').toLowerCase();
    return table.game.stats
      .filter((s) => isState(table.game, s.id) && s.label.toLowerCase().includes(typed))
      .map((s) => ({ name: s.label, value: s.id }));
  },
};
