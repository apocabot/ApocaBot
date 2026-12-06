import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
} from 'discord-api-types/v10';
import { cryptoRng, describeRoll, formatExpression, type Rng } from '../engine/dice.js';
import { NoCharacterError, resolveMove, type Band, type MoveResult } from '../engine/moves.js';
import { parseOptions } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { choosableStats, findMove, searchMoves, type Game, type Move } from '../games/index.js';
import { findTable, myCharacter, requireTable, speaker } from './context.js';
import type { Command } from './types.js';

export const BAND_LABELS: Record<Band, string> = {
  critical: '12+ · Great success',
  hit: '10+ · Success',
  partial: '7–9 · Mixed success',
  miss: '6− · Miss',
};

export function makeMoveCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'move',
      description: "Look up or roll one of your game's moves",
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

    async execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await requireTable(interaction, env);
      const { game } = table;
      const query = opts.string('name') ?? '';
      const move = findMove(game, query) ?? searchMoves(game, query, 1)[0];
      if (!move) throw new UserError(`${game.name} has no move matching \`${query}\`.`);

      const character = await myCharacter(interaction, env, table);
      let result: MoveResult;
      let hint: string | undefined;
      try {
        result = resolveMove(
          game,
          move,
          { stats: character?.stats, chosenStat: opts.string('stat'), bonus: opts.string('bonus') },
          rng,
        );
      } catch (e) {
        if (!(e instanceof NoCharacterError)) throw e;
        result = { kind: 'text' };
        hint = 'To roll this move, create a character with `/character new`.';
      }

      const parts = [move.text];
      if (hint) parts.push('', `*${hint}*`);
      if (result.kind === 'dice') {
        parts.push('', `🎲 ${describeRoll(result.roll)} = **${result.roll.total}**`);
      } else if (result.kind === 'banded') {
        parts.push(
          '',
          `🎲 ${describeRoll(result.roll)} = **${result.roll.total}**`,
          `**${BAND_LABELS[result.band]}**`,
          result.outcome,
        );
        if (result.advancedNote) parts.push('', `**12+, if you've advanced this move:** ${result.advancedNote}`);
      }
      return reply({
        author: { name: speaker(interaction, character) },
        title: result.kind === 'dice' ? `${move.name} (${formatExpression(result.expression)})` : move.name,
        description: parts.join('\n'),
        ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
        footer: { text: game.name },
      });
    },

    async autocomplete({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await findTable(interaction, env);
      if (!table) return [];
      const typed = opts.string(opts.focused ?? '') ?? '';
      if (opts.focused === 'stat') {
        const move = findMove(table.game, opts.string('name') ?? '');
        return statChoices(table.game, move, typed);
      }
      return searchMoves(table.game, typed).map((m) => ({ name: moveLabel(table.game, m), value: m.id }));
    },
  };
}

function moveLabel(game: Game, move: Move): string {
  const category = game.categories.find((c) => c.id === move.category)?.name;
  return (category ? `${move.name} · ${category}` : move.name).slice(0, 100);
}

function statChoices(game: Game, move: Move | undefined, typed: string) {
  const candidates =
    move && choosableStats(game, move).length
      ? choosableStats(game, move)
      : game.stats.filter((s) => s.type === 'modifier');
  const t = typed.toLowerCase();
  return candidates
    .filter((s) => s.id.startsWith(t) || s.label.toLowerCase().startsWith(t))
    .slice(0, 25)
    .map((s) => ({ name: s.label, value: s.id }));
}
