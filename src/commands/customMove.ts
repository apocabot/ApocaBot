/**
 * /custom-move: moves a table writes for its own campaign. They're used through /move like game
 * moves; this command creates, edits, deletes and lists them. Create and edit use a modal because
 * move text spans several lines.
 */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { deleteCustomMove, getCustomMove, listCustomMoves, MAX_MOVE_NAME, saveCustomMove } from '../db/customMoves.js';
import { customId, modal, modalValues } from '../discord/components.js';
import { parseOptions, userId } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { formatOutcomes, isMoveRoll, normalizeCustomRoll, parseOutcomes, type CustomMove } from '../engine/moves.js';
import { parseRoll, withDefaultDice } from '../engine/dice.js';
import { plainName, plainText } from '../engine/text.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { requireTable, type Table } from './context.js';
import type { Command } from './types.js';

const NAME = 'custom-move';

const nameOption = {
  type: ApplicationCommandOptionType.String,
  name: 'name',
  description: 'Start typing a custom move name',
  required: true,
  autocomplete: true,
  max_length: 80,
} as const;

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

function moveForm(title: string, id: string, move?: CustomMove) {
  return modal(id, title, [
    { id: 'name', label: 'Name', required: true, maxLength: 80, value: move?.name },
    {
      id: 'roll',
      label: 'Roll',
      description: 'e.g. +str, +1, 2d6+wis, 1d6. Leave blank for a text-only move.',
      maxLength: 60,
      value: move?.roll,
    },
    { id: 'text', label: 'Text', paragraph: true, required: true, maxLength: 1500, value: move?.text },
    {
      id: 'outcomes',
      label: 'Outcomes',
      description: 'One per line, starting with 10+, 7-9 or 6- (12+ optional). For 2d6 rolls.',
      paragraph: true,
      maxLength: 2500,
      placeholder: '10+: You do it.\n7-9: You do it, but...\n6-: The GM makes a move.',
      value: move ? formatOutcomes(move) : undefined,
    },
  ]);
}

export const customMoveCommand: Command = {
  definition: {
    name: NAME,
    description: 'Write your own moves for this campaign (use them with /move)',
    options: [
      { type: ApplicationCommandOptionType.Subcommand, name: 'create', description: 'Write a new custom move' },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'edit',
        description: 'Change a custom move',
        options: [nameOption],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'delete',
        description: 'Delete a custom move',
        options: [nameOption],
      },
      { type: ApplicationCommandOptionType.Subcommand, name: 'list', description: "List this campaign's custom moves" },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const { campaign } = await requireTable(interaction, env);

    switch (opts.subcommand) {
      case 'create':
        return moveForm('New custom move', customId(NAME, 'create'));
      case 'edit': {
        const move = await findCustom(env, campaign.id, opts.string('name') ?? '');
        return moveForm(`Edit ${move.name}`, customId(NAME, 'edit', move.slug), move);
      }
      case 'delete': {
        const move = await findCustom(env, campaign.id, opts.string('name') ?? '');
        await deleteCustomMove(env.DB, campaign.id, move.slug);
        return reply({ description: `Deleted the custom move **${move.name}**.` });
      }
      default: {
        const moves = await listCustomMoves(env.DB, campaign.id);
        if (!moves.length) return ephemeral('No custom moves yet. Write one with `/custom-move create`.');
        return reply(
          {
            title: 'Custom moves',
            description: `${moves.map((m) => `• **${m.name}**${m.roll ? ` (roll ${m.roll})` : ''}`).join('\n')}\n\nUse them with \`/move\`.`,
          },
          { private: true },
        );
      }
    }
  },

  async autocomplete({ interaction, env }) {
    const table = await requireTable(interaction, env).catch(() => null);
    if (!table) return [];
    const typed = (parseOptions(interaction.data.options).string('name') ?? '').toLowerCase();
    return (await listCustomMoves(env.DB, table.campaign.id))
      .filter((m) => m.name.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((m) => ({ name: m.name, value: m.slug }));
  },

  async modal({ interaction, env, action, payload }) {
    const values = modalValues(interaction.data);
    try {
      const table = await requireTable(interaction, env);
      const move = buildMove(table, values);
      await saveCustomMove(
        env.DB,
        table.campaign.id,
        userId(interaction),
        move,
        action === 'edit' ? payload : undefined,
      );
      return reply({
        title: `${action === 'edit' ? 'Updated' : 'New'} custom move: ${move.name}`,
        description: [
          move.text,
          '',
          move.roll ? `Roll: ${move.roll}` : 'Text only',
          '',
          `Use it with \`/move name:${move.name}\`.`,
        ].join('\n'),
      });
    } catch (e) {
      if (e instanceof UserError) return ephemeral(withDraft(e.message, action, values));
      throw e;
    }
  },
};

async function findCustom(env: AppEnv, campaignId: number, nameOrSlug: string): Promise<CustomMove> {
  const move = await getCustomMove(env.DB, campaignId, slugify(nameOrSlug));
  if (!move)
    throw new UserError(`There's no custom move called \`${nameOrSlug}\`. See them with \`/custom-move list\`.`);
  return move;
}

function buildMove({ game }: Table, values: Map<string, string>): CustomMove {
  const name = plainName(values.get('name') ?? '', MAX_MOVE_NAME);
  const slug = slugify(name);
  if (!slug) throw new UserError('The name needs at least one letter or number.');
  const text = plainText(values.get('text') ?? '');
  if (!text) throw new UserError('The move needs some text.');
  const roll = normalizeCustomRoll(game, values.get('roll') ?? '');
  const outcomes = parseOutcomes(values.get('outcomes') ?? '');
  const hasOutcomes = Object.values(outcomes).some(Boolean);
  if (hasOutcomes && !(roll && isMoveRoll(withDefaultDice(parseRoll(roll))))) {
    throw new UserError(
      'Outcomes only apply to moves that roll 2d6 (like `+str` or `2d6+1`). Change the roll or leave outcomes blank.',
    );
  }
  return { slug, name, roll, text, ...outcomes };
}

/** Modal errors close the form, so give the player their text back to copy. */
function withDraft(message: string, action: string, values: Map<string, string>): string {
  const draft = ['name', 'roll', 'text', 'outcomes']
    .map((k) => values.get(k)?.trim())
    .filter(Boolean)
    .join('\n\n')
    .replace(/```/g, "'''")
    .slice(0, 1700);
  return `${message}\n\nHere's what you wrote, to copy into \`/custom-move ${action}\`:\n\`\`\`\n${draft}\n\`\`\``;
}
