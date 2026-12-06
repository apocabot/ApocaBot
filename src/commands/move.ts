import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  type APIInteraction,
} from 'discord-api-types/v10';
import { getCustomMove, listCustomMoves } from '../db/customMoves.js';
import { buttonRow, customId } from '../discord/components.js';
import { parseOptions } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { cryptoRng, describeRoll, formatExpression, type Rng } from '../engine/dice.js';
import {
  NoCharacterError,
  resolveCustomMove,
  resolveMove,
  type Band,
  type CustomMove,
  type MoveInput,
  type MoveResult,
} from '../engine/moves.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { choosableStats, findMove, searchMoves, type Game, type Move } from '../games/index.js';
import { slugify } from './customMove.js';
import { findTable, myCharacter, requireTable, speaker, type Table } from './context.js';
import type { Command } from './types.js';

export const BAND_LABELS: Record<Band, string> = {
  critical: '12+ · Great success',
  hit: '10+ · Success',
  partial: '7–9 · Mixed success',
  miss: '6− · Miss',
};

/** Autocomplete values for custom moves carry this prefix; game move values are plain ids. */
const CUSTOM = 'custom:';

interface MoveRequest {
  /** A game move id, "custom:<slug>", or whatever the player typed. */
  ref: string;
  stat?: string;
  bonus?: string;
}

type Found = { kind: 'game'; move: Move } | { kind: 'custom'; move: CustomMove };

export function makeMoveCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'move',
      description: "Look up or roll one of your game's moves, or a custom move",
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'name',
          description: 'Start typing a move name',
          required: true,
          autocomplete: true,
          max_length: 100,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'bonus',
          description: 'Extra to add, e.g. +1, -1, +1d4',
          max_length: 50,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'stat',
          description: 'For moves where you choose the stat',
          autocomplete: true,
          max_length: 30,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      return runMove(interaction, env, rng, {
        ref: opts.string('name') ?? '',
        stat: opts.string('stat'),
        bonus: opts.string('bonus'),
      });
    },

    /** "Roll this move": the clicker rolls the same move with the same stat and bonus. */
    button({ interaction, env, payload }) {
      const [ref = '', stat = '', bonus = ''] = payload.split('|');
      return runMove(interaction, env, rng, { ref, stat: stat || undefined, bonus: bonus || undefined });
    },

    async autocomplete({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await findTable(interaction, env);
      if (!table) return [];
      const typed = opts.string(opts.focused ?? '') ?? '';
      if (opts.focused === 'stat') {
        const found = await findAny(env, table, opts.string('name') ?? '');
        return statChoices(table.game, found?.kind === 'game' ? found.move : undefined, typed);
      }
      const t = typed.toLowerCase();
      const customs = (await listCustomMoves(env.DB, table.campaign.id))
        .filter((m) => m.name.toLowerCase().includes(t))
        .map((m) => ({ name: `${m.name} · Custom`.slice(0, 100), value: `${CUSTOM}${m.slug}` }));
      const moves = searchMoves(table.game, typed).map((m) => ({ name: moveLabel(table.game, m), value: m.id }));
      return [...customs, ...moves].slice(0, 25);
    },
  };
}

async function runMove(interaction: APIInteraction, env: AppEnv, rng: Rng, req: MoveRequest) {
  const table = await requireTable(interaction, env);
  const { game } = table;
  const found = await findAny(env, table, req.ref);
  if (!found)
    throw new UserError(`${game.name} has no move matching \`${req.ref}\`, and there's no custom move by that name.`);

  const character = await myCharacter(interaction, env, table);
  const input: MoveInput = { stats: character?.stats, chosenStat: req.stat, bonus: req.bonus };
  let result: MoveResult;
  let hint: string | undefined;
  try {
    result =
      found.kind === 'game'
        ? resolveMove(game, found.move, input, rng)
        : resolveCustomMove(game, found.move, input, rng);
  } catch (e) {
    if (!(e instanceof NoCharacterError)) throw e;
    result = { kind: 'text' };
    hint = 'To roll this move, create a character with `/character new`.';
  }

  const move = found.move;
  const parts = [move.text];
  if (hint) parts.push('', `*${hint}*`);
  if (result.kind !== 'text') parts.push('', `🎲 ${describeRoll(result.roll)} = **${result.roll.total}**`);
  if (result.kind === 'banded') {
    parts.push(`**${BAND_LABELS[result.band]}**`);
    if (result.outcome) parts.push(result.outcome);
    if (result.advancedNote) parts.push('', `**12+, if you've advanced this move:** ${result.advancedNote}`);
  }

  const ref = found.kind === 'game' ? found.move.id : `${CUSTOM}${found.move.slug}`;
  const button =
    result.kind === 'text'
      ? undefined
      : buttonRow('Roll this move', customId('move', 'roll', [ref, req.stat ?? '', req.bonus ?? ''].join('|')));
  return reply(
    {
      author: { name: speaker(interaction, character) },
      title: result.kind === 'dice' ? `${move.name} (${formatExpression(result.expression)})` : move.name,
      description: parts.join('\n'),
      ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
      footer: { text: found.kind === 'custom' ? `${game.name} · Custom move` : game.name },
    },
    button ? { components: [button] } : {},
  );
}

/** Resolves a move reference: autocomplete value, game move id, custom move name, or search. */
async function findAny(env: AppEnv, table: Table, ref: string): Promise<Found | null> {
  const { game, campaign } = table;
  if (ref.startsWith(CUSTOM)) {
    const custom = await getCustomMove(env.DB, campaign.id, ref.slice(CUSTOM.length));
    return custom ? { kind: 'custom', move: custom } : null;
  }
  const exact = findMove(game, ref);
  if (exact) return { kind: 'game', move: exact };
  const custom = slugify(ref) ? await getCustomMove(env.DB, campaign.id, slugify(ref)) : null;
  if (custom) return { kind: 'custom', move: custom };
  const searched = searchMoves(game, ref, 1)[0];
  return searched ? { kind: 'game', move: searched } : null;
}

function moveLabel(game: Game, move: Move): string {
  const category = game.categories.find((c) => c.id === move.category)?.name;
  return (category ? `${move.name} · ${category}` : move.name).slice(0, 100);
}

function statChoices(game: Game, move: Move | undefined, typed: string) {
  const choosable = move ? choosableStats(game, move) : [];
  const candidates = choosable.length ? choosable : game.stats.filter((s) => s.type === 'modifier');
  const t = typed.toLowerCase();
  return candidates
    .filter((s) => s.id.startsWith(t) || s.label.toLowerCase().startsWith(t))
    .slice(0, 25)
    .map((s) => ({ name: s.label, value: s.id }));
}
