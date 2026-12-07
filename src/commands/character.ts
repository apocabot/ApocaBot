import {
  type APIInteraction,
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  InteractionResponseType,
  MessageFlags,
} from 'discord-api-types/v10';
import { createCharacter, updateCharacter } from '../db/characters.js';
import { listCustomMoves } from '../db/customMoves.js';
import { modalChoices, modalValues } from '../discord/components.js';
import { favoriteCandidates, favoriteOptions, resolveFavorites } from '../engine/favorites.js';
import { parseOptions, userId } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { applySet, defaultStats, describeChange, parseAssignments, renderSheet, type Change } from '../engine/sheet.js';
import { myCharacter, requireMyCharacter, requireTable, statExample } from './context.js';
import { editForm, loadSheet, sheetAfterEdit, sheetComponent, sheetMessage, sheetModal } from './sheet.js';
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
            description: 'Replace your existing character, resetting their stats (default: no)',
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'show',
        description: 'Show a character sheet (only you see it unless you share it)',
        options: [
          { type: ApplicationCommandOptionType.User, name: 'player', description: 'Whose sheet (default: yours)' },
          {
            type: ApplicationCommandOptionType.Boolean,
            name: 'share',
            description: 'Post it for the whole channel (default: only you see it)',
          },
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
      return editForm(
        game,
        await requireMyCharacter(interaction, env, table),
        await listCustomMoves(env.DB, table.campaign.id),
        false,
      );
    }

    if (opts.subcommand === 'rename') {
      const name = (opts.string('name') ?? '').trim();
      if (!name) throw new UserError('Give your character a name.');
      const updated = await updateCharacter(env.DB, campaign.id, userId(interaction), () => ({ name, result: null }));
      if (!updated) throw new UserError("You don't have a character here yet. Create one with `/character new`.");
      return reply({ description: `**${updated.before.name}** is now **${updated.after.name}**.` });
    }

    // show: the interactive sheet for your own character, read-only for someone else's.
    const target = opts.id('player') ?? userId(interaction);
    const data = await loadSheet(env, table, target);
    if (!data) {
      return ephemeral(
        target === userId(interaction)
          ? `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`
          : `<@${target}> doesn't have a character in this channel's campaign.`,
      );
    }
    const mine = target === userId(interaction);
    const shared = !!opts.boolean('share');
    // Notes may hold secrets: only on your own private sheet.
    const message = sheetMessage(data, { interactive: mine, showNotes: mine && !shared });
    return {
      type: InteractionResponseType.ChannelMessageWithSource,
      data: { ...message, flags: message.flags! | (shared ? 0 : MessageFlags.Ephemeral) },
    };
  },

  button({ interaction, env, action, payload, effects }) {
    return sheetComponent(interaction, env, action, payload, effects);
  },

  async modal({ interaction, env, action, payload, effects }) {
    if (action === 'add' || action === 'chg' || action === 'items' || action === 'rel')
      return sheetModal(interaction, env, action, payload, effects);
    const values = modalValues(interaction.data);
    try {
      const saved = await saveEdit(interaction, env, values, modalChoices(interaction.data).get('favorites'));
      return payload === 'sheet'
        ? sheetAfterEdit(interaction, env, await requireTable(interaction, env), saved, effects)
        : saved;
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

/** Saves the edit form. `favorites` is undefined when the form had no moves menu (then they're kept). */
async function saveEdit(
  interaction: APIInteraction,
  env: AppEnv,
  values: Map<string, string>,
  favorites: string[] | undefined,
) {
  const table = await requireTable(interaction, env);
  const candidates = favorites ? favoriteCandidates(table.game, await listCustomMoves(env.DB, table.campaign.id)) : [];
  const name = (values.get('name') ?? '').trim();
  if (!name) throw new UserError('Give your character a name.');
  const statsText = (values.get('stats') ?? '').trim();
  const assignments = statsText ? parseAssignments(statsText) : [];

  const updated = await updateCharacter<Change[]>(env.DB, table.campaign.id, userId(interaction), (c) => {
    const applied = applySet(table.game, c.stats, assignments);
    // Keep picks the menu couldn't show (more than 25 to choose from) and drop unknown ones.
    const shown = new Set(favoriteOptions(candidates, c.features.favorites ?? []).map((m) => m.ref));
    const picked = favorites
      ? resolveFavorites(candidates, [...(c.features.favorites ?? []).filter((f) => !shown.has(f)), ...favorites]).map(
          (m) => m.ref,
        )
      : undefined;
    return {
      name,
      stats: applied.values,
      ...(picked ? { features: { ...c.features, favorites: picked } } : {}),
      result: applied.changes,
    };
  });
  if (!updated) throw new UserError("You don't have a character here yet. Create one with `/character new`.");

  const { before, after, result } = updated;
  const lines = result
    .filter((c) => c.from !== c.to)
    .map((c) => describeChange(table.game, c, before.stats, after.stats));
  if (before.name !== after.name) lines.unshift(`**Name:** ${before.name} → ${after.name}`);
  const was = before.features.favorites ?? [];
  const now = after.features.favorites ?? [];
  if (was.join() !== now.join()) {
    const names = resolveFavorites(candidates, now).map((m) => m.name);
    lines.push(`**Your moves:** ${names.length ? names.join(', ') : 'none'}`);
  }
  return reply({
    author: { name: after.name },
    description: lines.length ? lines.join('\n') : 'No changes.',
    footer: { text: table.game.name },
  });
}
