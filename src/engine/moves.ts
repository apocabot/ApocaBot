/**
 * Resolving a game move: build the roll from the move's `roll` rule, the player's stats and any
 * bonus, then pick the outcome text.
 */
import type { Game, Move } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import { choosableStats, findStat } from '../games/index.js';
import { evaluateRoll, outcomeFor, parseRoll, type RollResult, type Rng, type Term } from './dice.js';
import { statValue, type StatValues } from './sheet.js';

export type Band = 'critical' | 'hit' | 'partial' | 'miss';

export type MoveResult =
  | { kind: 'text' }
  | { kind: 'dice'; roll: RollResult; expression: Term[] }
  | {
      kind: 'banded';
      roll: RollResult;
      band: Band;
      outcome: string;
      /** For critical: 'advanced' games, the 12+ text shown as a note under a 10+ result. */
      advancedNote?: string;
    };

export interface MoveInput {
  /** The player's stats, or undefined if they have no character in this campaign. */
  stats: StatValues | undefined;
  /** Stat picked for "choose" moves. */
  chosenStat?: string;
  /** Extra expression such as "+1", "-1+1d4", "+str". */
  bonus?: string;
}

export class MoveError extends UserError {}

/** The move needs stats but the player has no character; callers may still show the move text. */
export class NoCharacterError extends MoveError {}

export function resolveMove(game: Game, move: Move, input: MoveInput, rng: Rng): MoveResult {
  const roll = move.roll;
  if (roll === undefined) return { kind: 'text' };

  const bonus = parseBonus(input.bonus);
  const lookup = (id: string) => {
    if (!input.stats) {
      throw new NoCharacterError('You need a character to roll with stats. Create one with `/character new`.');
    }
    const stat = findStat(game, id);
    const value = stat ? statValue(game, input.stats, stat.id) : undefined;
    if (value === undefined && stat) {
      const example = stat.type === 'die' ? `${stat.id} ${stat.choices[0]}` : `${stat.id} 1`;
      throw new MoveError(`Your ${stat.label} isn't set yet. Set it with \`/stat set\` (for example \`${example}\`).`);
    }
    return value;
  };

  if (typeof roll === 'object' && 'dice' in roll) {
    const expression = [...parseRoll(roll.dice), ...bonus];
    const result = evaluateRoll(expression, rng, lookup);
    return { kind: 'dice', roll: result, expression };
  }

  const terms: Term[] = [{ kind: 'dice', sign: 1, count: 2, sides: 6 }];
  if (roll === 'choose' || typeof roll === 'object') {
    const options = choosableStats(game, move);
    const picked = input.chosenStat ? options.find((s) => s.id === findStat(game, input.chosenStat!)?.id) : undefined;
    if (!picked) {
      throw new MoveError(`Pick a stat to roll with (the \`stat\` option): ${options.map((s) => s.label).join(', ')}.`);
    }
    terms.push({ kind: 'stat', sign: 1, name: picked.id });
  } else if (roll !== 'plain') {
    terms.push({ kind: 'stat', sign: 1, name: roll });
  }
  terms.push(...bonus);

  const result = evaluateRoll(terms, rng, lookup);
  const outcomes = move.outcomes!;
  const band: Band =
    result.total >= 12 && outcomes.critical && game.critical === 'always' ? 'critical' : outcomeFor(result.total);
  const advancedNote =
    result.total >= 12 && outcomes.critical && game.critical === 'advanced' ? outcomes.critical : undefined;
  return {
    kind: 'banded',
    roll: result,
    band,
    outcome: band === 'critical' ? outcomes.critical! : outcomes[band],
    ...(advancedNote ? { advancedNote } : {}),
  };
}

function parseBonus(bonus: string | undefined): Term[] {
  if (!bonus?.trim()) return [];
  const trimmed = bonus.trim();
  // A bonus always adds to the move's roll, so "1" means "+1".
  return parseRoll(/^[+-]/.test(trimmed) ? trimmed : `+${trimmed}`);
}
