import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { getCampaignState, updateCampaignState } from '../db/campaigns.js';
import { applySet, applyShift, campaignScope, describeChange, parseAssignments, type Change } from '../engine/sheet.js';
import { plainName } from '../engine/text.js';
import { findCampaignStat, findStat } from '../games/index.js';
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
          {
            type: ApplicationCommandOptionType.String,
            name: 'note',
            description: 'Why it changed, shown with the change, e.g. orc axe (default: none)',
            max_length: 100,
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
          {
            type: ApplicationCommandOptionType.String,
            name: 'note',
            description: 'Why it changed, shown with the change, e.g. orc axe (default: none)',
            max_length: 100,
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
    const apply = isSet ? applySet : applyShift;
    const assignments = parseAssignments(opts.string(isSet ? 'values' : 'changes') ?? '');
    // Stats shared by the table (Masks Team) live on the campaign; everything else on the character.
    const shared = assignments.filter((a) => !findStat(game, a.token) && findCampaignStat(game, a.token));
    const own = assignments.filter((a) => !shared.includes(a));
    const lines: string[] = [];
    let author: string | undefined;

    // Check shared stats first, so a bad shared value doesn't leave the character half-changed.
    if (shared.length) apply(campaignScope(game), (await getCampaignState(env.DB, campaign.id)).stats, shared);
    if (own.length) {
      const updated = await updateCharacter<Change[]>(env.DB, campaign.id, userId(interaction), (c) => {
        const applied = apply(game, c.stats, own);
        return { stats: applied.values, result: applied.changes };
      });
      if (!updated)
        throw new UserError(
          `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`,
        );
      const { before, after, result: changes } = updated;
      author = after.name;
      lines.push(...changes.map((c) => describeChange(game, c, before.stats, after.stats)));
    }
    if (shared.length) {
      const scope = campaignScope(game);
      const updated = await updateCampaignState(env.DB, campaign.id, (st) => {
        const applied = apply(scope, st.stats, shared);
        return { state: { ...st, stats: applied.values }, result: applied.changes };
      });
      lines.push(
        ...updated.result.map((c) => `${describeChange(scope, c, updated.before.stats, updated.after.stats)} (shared)`),
      );
    }

    const note = plainName(opts.string('note') ?? '', 100);
    if (note) lines.push(`*${note}*`);
    return reply({
      ...(author ? { author: { name: author } } : {}),
      description: lines.join('\n'),
      footer: { text: game.name },
    });
  },
};
