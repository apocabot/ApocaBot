import {
  type APIInteraction,
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { createCharacter, getCharacter, updateCharacter, type Character } from '../db/characters.js';
import { listItems } from '../db/items.js';
import { customId, modal, modalValues } from '../discord/components.js';
import { parseOptions, userId } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import {
  applySet,
  campaignScope,
  defaultStats,
  formatStat,
  describeChange,
  parseAssignments,
  renderSheet,
  signed,
  statValue,
  type Change,
} from '../engine/sheet.js';
import type { Game } from '../games/index.js';
import { myCharacter, requireMyCharacter, requireTable, statExample } from './context.js';
import { renderItems } from './items.js';
import { getCampaignState } from '../db/campaigns.js';
import { entries, formatEntry, NO_SIDE, sideLabel, type RelationState } from '../engine/relations.js';
import { spikeMarker } from '../engine/spikes.js';
import type { Command } from './types.js';
import type { AppEnv } from '../env.js';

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
        name: 'edit',
        description: 'Edit your name and all your stats in a form',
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

    if (opts.subcommand === 'edit') {
      const character = await requireMyCharacter(interaction, env, table);
      return modal(customId('character', 'edit'), `Edit ${character.name}`, [
        { id: 'name', label: 'Name', required: true, maxLength: 80, value: character.name },
        {
          id: 'stats',
          label: 'Stats',
          description: `One per line: stat and value. Stats: ${game.stats.map((s) => s.id).join(', ')}`,
          paragraph: true,
          maxLength: 1000,
          value: statLines(game, character),
        },
      ]);
    }

    if (opts.subcommand === 'rename') {
      const name = (opts.string('name') ?? '').trim();
      if (!name) throw new UserError('Give your character a name.');
      const updated = await updateCharacter(env.DB, campaign.id, userId(interaction), () => ({ name, result: null }));
      if (!updated) throw new UserError("You don't have a character here yet. Create one with `/character new`.");
      return reply({ description: `**${updated.before.name}** is now **${updated.after.name}**.` });
    }

    // show
    const target = opts.id('player') ?? userId(interaction);
    const character = await getCharacter(env.DB, campaign.id, target);
    if (!character) {
      return ephemeral(
        target === userId(interaction)
          ? `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`
          : `<@${target}> doesn't have a character in this channel's campaign.`,
      );
    }
    const [gear, notes, shared] = await Promise.all([
      listItems(env.DB, character.id, 'gear'),
      listItems(env.DB, character.id, 'note'),
      getCampaignState(env.DB, campaign.id),
    ]);
    const sections = [renderSheet(game, character.stats, (s) => spikeMarker(character.features.spikes, s.id))];
    const relations = renderRelations(game, character.features.relations);
    if (relations) sections.push(relations);
    const scope = campaignScope(game);
    const sharedLines = game.campaign_stats.map(
      (s) => `**${s.label} (shared):** ${formatStat(scope, s, shared.stats)}`,
    );
    if (sharedLines.length) sections.push(sharedLines.join('\n'));
    if (gear.length) sections.push(`**Gear**\n${renderItems(gear)}`);
    if (notes.length) sections.push(`**Notes**\n${renderItems(notes)}`);
    return reply(
      { title: character.name, description: sections.join('\n\n'), footer: { text: game.name } },
      { private: !opts.boolean('share') },
    );
  },

  async modal({ interaction, env }) {
    const values = modalValues(interaction.data);
    try {
      return await saveEdit(interaction, env, values);
    } catch (e) {
      // A failed modal closes the form: give the player back what they typed.
      if (!(e instanceof UserError)) throw e;
      const draft = [values.get('name'), values.get('stats')]
        .map((v) => v?.trim())
        .filter(Boolean)
        .join('\n\n')
        .replace(/```/g, "'''")
        .slice(0, 1700);
      throw new UserError(
        `${e.message}\n\nHere's what you wrote, to copy into \`/character edit\`:\n\`\`\`\n${draft}\n\`\`\``,
      );
    }
  },
};

async function saveEdit(interaction: APIInteraction, env: AppEnv, values: Map<string, string>) {
  const table = await requireTable(interaction, env);
  const name = (values.get('name') ?? '').trim();
  if (!name) throw new UserError('Give your character a name.');
  const statsText = (values.get('stats') ?? '').trim();
  const assignments = statsText ? parseAssignments(statsText) : [];

  const updated = await updateCharacter<Change[]>(env.DB, table.campaign.id, userId(interaction), (c) => {
    const applied = applySet(table.game, c.stats, assignments);
    return { name, stats: applied.values, result: applied.changes };
  });
  if (!updated) throw new UserError("You don't have a character here yet. Create one with `/character new`.");

  const { before, after, result } = updated;
  const lines = result
    .filter((c) => c.from !== c.to)
    .map((c) => describeChange(table.game, c, before.stats, after.stats));
  if (before.name !== after.name) lines.unshift(`**Name:** ${before.name} → ${after.name}`);
  return reply({
    author: { name: after.name },
    description: lines.length ? lines.join('\n') : 'No changes.',
    footer: { text: table.game.name },
  });
}

/** "**Hx:** Lucky +2, Bob -1" lines for the game's relations that have entries. */
function renderRelations(game: Game, state: Record<string, RelationState> | undefined): string {
  return game.relations
    .flatMap((r) =>
      (r.sides?.map((s) => s.id) ?? [NO_SIDE]).flatMap((side) => {
        const list = entries(state?.[r.id], side);
        if (!list.length) return [];
        const heading = sideLabel(r, side) ? `${r.label} (${sideLabel(r, side)})` : r.label;
        return [`**${heading}:** ${list.map((e) => formatEntry(r, e)).join(', ')}`];
      }),
    )
    .join('\n');
}

/** The character's stats as editable "id value" lines (unset dice and checks are left out). */
function statLines(game: Game, character: Character): string {
  return game.stats
    .flatMap((s) => {
      if (s.type === 'checks') return [];
      const v = statValue(game, character.stats, s.id);
      if (v === undefined || v === '') return [];
      return [`${s.id} ${s.type === 'modifier' && typeof v === 'number' ? signed(v) : v}`];
    })
    .join('\n');
}
