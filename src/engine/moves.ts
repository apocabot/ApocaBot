/**
 * Resolving moves: build the roll from the move's rule, the player's stats and any bonus, then
 * pick the outcome text. Handles game moves (from YAML) and custom moves (written by a table).
 */
import type { Game, Move } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import { choosableStats, findStat } from '../games/index.js';
import {
  evaluateRoll,
  outcomeFor,
  parseRoll,
  withDefaultDice,
  type RollResult,
  type Rng,
  type StatLookup,
  type Term,
} from './dice.js';
import { numericValue, statValue, type StatValues } from './sheet.js';
import { applySpikes, type SpikeState } from './spikes.js';
import type { FeatureState } from './state.js';

export type Band = 'critical' | 'hit' | 'partial' | 'miss';

export interface Outcomes {
  critical?: string | null;
  hit?: string | null;
  partial?: string | null;
  miss?: string | null;
}

/** Side effects a roll has on the character, for the command to save, plus notes to show. */
export interface RollEffects {
  /** New spike state (The Veil), if the roll changed it. */
  spikes?: SpikeState;
  /**
   * The roll's terms before spikes changed them. Saving re-applies spikes to the character as
   * stored at save time, so concurrent rolls can't overwrite each other's spikes.
   */
  spikeTerms?: Term[];
  notes: string[];
}

export type MoveResult =
  | { kind: 'text' }
  | ({ kind: 'dice'; roll: RollResult; expression: Term[] } & RollEffects)
  | ({
      kind: 'banded';
      roll: RollResult;
      band: Band;
      outcome: string;
      /** For critical: 'advanced' games, the 12+ text shown as a note under a 10+ result. */
      advancedNote?: string;
    } & RollEffects);

export interface MoveInput {
  /** The player's stats, or undefined if they have no character in this campaign. */
  stats: StatValues | undefined;
  /** Stat picked for "choose" moves. */
  chosenStat?: string;
  /** Extra expression such as "+1", "-1+1d4", "+str". */
  bonus?: string;
  /** Named modifiers to add, e.g. { label: "Hx with Lucky", value: 2 } from /move's `with`. */
  extras?: { label: string; value: number }[];
  /** The character's feature state (for spikes). */
  features?: FeatureState;
}

/** A move a table wrote for its campaign (stored in D1). */
export interface CustomMove extends Outcomes {
  slug: string;
  name: string;
  /** Dice expression, or '' for a text-only move. With no dice it rolls 2d6. */
  roll: string;
  text: string;
  /** Who made it (Discord user id); only listCustomMoves reads it. */
  created_by?: string;
}

export class MoveError extends UserError {}

/** The move needs stats but the player has no character; callers may still show the move text. */
export class NoCharacterError extends MoveError {}

/**
 * Looks up stats by id or label in the player's sheet, with errors a player can act on.
 * Shared by /roll, game moves and custom moves.
 */
export function statLookup(game: Game, stats: StatValues | undefined): StatLookup {
  return (token) => {
    const stat = findStat(game, token);
    if (!stat) throw new MoveError(unknownStat(game, token));
    if (!stats)
      throw new NoCharacterError('You need a character to roll with stats. Create one with `/character new`.');
    const value = stat.type === 'checks' ? numericValue(game, stats, stat.id) : statValue(game, stats, stat.id);
    if (value === undefined || Array.isArray(value)) {
      const example = stat.type === 'die' ? `${stat.id} ${stat.choices[0]}` : `${stat.id} 1`;
      throw new MoveError(`Your ${stat.label} isn't set yet. Set it with \`/stat set\` (for example \`${example}\`).`);
    }
    return value;
  };
}

const unknownStat = (game: Game, token: string) =>
  `${game.name} has no stat \`${token}\`. Its stats are: ${game.stats.map((s) => s.id).join(', ')}.`;

export function resolveMove(game: Game, move: Move, input: MoveInput, rng: Rng): MoveResult {
  const roll = move.roll;
  if (roll === undefined) return { kind: 'text' };
  const bonus = [...parseBonus(input.bonus), ...extraTerms(input)];
  const lookup = statLookup(game, input.stats);

  if (typeof roll === 'object' && 'dice' in roll) {
    const expression = [...parseRoll(roll.dice), ...bonus];
    return { kind: 'dice', roll: evaluateRoll(expression, rng, lookup), expression, notes: [] };
  }

  let terms: Term[] = [{ kind: 'dice', sign: 1, count: 2, sides: 6 }];
  if (typeof roll === 'object' && 'count' in roll) {
    const stat = game.stats.find((s) => s.id === roll.count)!;
    if (!input.stats)
      throw new NoCharacterError('You need a character to roll this move. Create one with `/character new`.');
    terms.push({
      kind: 'mod',
      sign: 1,
      value: numericValue(game, input.stats, stat.id) ?? 0,
      label: `${stat.label} marked`,
    });
  } else if (roll === 'choose' || typeof roll === 'object') {
    const options = choosableStats(game, move);
    const chosen = input.chosenStat ? findStat(game, input.chosenStat)?.id : undefined;
    const picked = options.find((s) => s.id === chosen);
    if (!picked) {
      throw new MoveError(`Pick a stat to roll with (the \`stat\` option): ${options.map((s) => s.label).join(', ')}.`);
    }
    terms.push({ kind: 'stat', sign: 1, name: picked.id });
  } else if (roll !== 'plain') {
    terms.push({ kind: 'stat', sign: 1, name: roll });
  }
  terms.push(...checkPenalties(game, move, input.stats));

  const unspiked = [...terms];
  const spiked = applySpikes(game, terms, input.features?.spikes);
  if (spiked) {
    // Resolve the state's value before spikes may replace it with a flat modifier.
    // (Also makes sure the player has a character.)
    lookup((terms.find((t) => t.kind === 'stat') as Extract<Term, { kind: 'stat' }>).name);
    terms = spiked.terms;
  }
  const result = banded(game, evaluateRoll([...terms, ...bonus], rng, lookup), move.outcomes!);
  return spiked ? { ...result, spikes: spiked.state, spikeTerms: unspiked, notes: spiked.notes } : result;
}

/** Marked checks that affect this move, e.g. Masks Afraid gives -2 to Directly Engage. */
function checkPenalties(game: Game, move: Move, stats: StatValues | undefined): Term[] {
  if (!stats) return [];
  return game.stats.flatMap((s) => {
    if (s.type !== 'checks' || !s.choices) return [];
    const marked = (statValue(game, stats, s.id) as string[]) ?? [];
    return s.choices
      .filter((c) => c.affects?.moves.includes(move.id) && marked.includes(c.id))
      .map((c): Term => ({
        kind: 'mod',
        sign: c.affects!.by < 0 ? -1 : 1,
        value: Math.abs(c.affects!.by),
        label: c.label,
      }));
  });
}

function extraTerms(input: MoveInput): Term[] {
  return (input.extras ?? []).map((e) => ({
    kind: 'mod',
    sign: e.value < 0 ? -1 : 1,
    value: Math.abs(e.value),
    label: e.label,
  }));
}

export function resolveCustomMove(game: Game, move: CustomMove, input: MoveInput, rng: Rng): MoveResult {
  if (!move.roll.trim()) return { kind: 'text' };
  const base = withDefaultDice(parseRoll(move.roll));
  const expression = [...base, ...parseBonus(input.bonus)];
  const result = evaluateRoll(expression, rng, statLookup(game, input.stats));
  return isMoveRoll(base) ? banded(game, result, move) : { kind: 'dice', roll: result, expression, notes: [] };
}

/** Checks a custom move's roll against the game and returns its tidy form ('' for none). */
export function normalizeCustomRoll(game: Game, roll: string): string {
  if (!roll.trim()) return '';
  return parseRoll(roll)
    .map((t, i) => {
      const op = t.sign === -1 ? '-' : i === 0 && t.kind !== 'stat' ? '' : '+';
      if (t.kind === 'dice') return `${op}${t.count}d${t.sides}`;
      if (t.kind === 'mod') return `${op}${t.value}`;
      const stat = findStat(game, t.name);
      if (!stat) throw new MoveError(unknownStat(game, t.name));
      return `${op}${stat.id}`;
    })
    .join('');
}

/** True when the terms are 2d6 plus modifiers and stats: the PbtA move roll. */
export function isMoveRoll(terms: Term[]): boolean {
  const dice = terms.filter((t) => t.kind === 'dice');
  return dice.length === 1 && dice[0]!.sign === 1 && dice[0]!.count === 2 && dice[0]!.sides === 6;
}

function banded(game: Game, roll: RollResult, outcomes: Outcomes): Extract<MoveResult, { kind: 'banded' }> {
  const twelve = roll.total >= game.critical_at && !!outcomes.critical;
  const band: Band = twelve && game.critical === 'always' ? 'critical' : outcomeFor(roll.total);
  const advancedNote = twelve && game.critical === 'advanced' ? outcomes.critical! : undefined;
  return {
    kind: 'banded',
    roll,
    band,
    outcome: outcomes[band] ?? '',
    ...(advancedNote ? { advancedNote } : {}),
    notes: [],
  };
}

function parseBonus(bonus: string | undefined): Term[] {
  if (!bonus?.trim()) return [];
  const trimmed = bonus.trim();
  // A bonus always adds to the move's roll, so "1" means "+1".
  return parseRoll(/^[+-]/.test(trimmed) ? trimmed : `+${trimmed}`);
}

/** Line prefixes for outcomes: "10+", "10+:", "7-9", "7–9.", "6-", "6−)" ... */
const OUTCOME_MARKERS: [RegExp, keyof Outcomes][] = [
  [/^12\s*\+\s*[:.)]?\s*/, 'critical'],
  [/^10\s*\+\s*[:.)]?\s*/, 'hit'],
  [/^7\s*[-–—]\s*9\s*[:.)]?\s*/, 'partial'],
  [/^6\s*[-−–—]\s*[:.)]?\s*/, 'miss'],
];

/**
 * Parses outcomes written one per line, each starting with 12+, 10+, 7-9 or 6-. Lines without a
 * marker continue the previous outcome.
 */
export function parseOutcomes(input: string): Outcomes {
  const out: Outcomes = {};
  let current: keyof Outcomes | undefined;
  for (const raw of input.split('\n')) {
    const line = raw.trim();
    const marker = OUTCOME_MARKERS.map(([re, key]) => ({ m: re.exec(line), key })).find((x) => x.m);
    if (marker) {
      current = marker.key;
      if (out[current] !== undefined) throw new MoveError(`The ${marker.m![0].trim()} outcome is written twice.`);
      out[current] = line.slice(marker.m![0].length);
    } else if (current) {
      out[current] = `${out[current]}\n${line}`;
    } else if (line) {
      throw new MoveError('Start each outcome on its own line with 10+, 7-9 or 6- (and optionally 12+).');
    }
  }
  for (const key of Object.keys(out) as (keyof Outcomes)[]) out[key] = out[key]!.trim() || null;
  return out;
}

/** The inverse of parseOutcomes, for pre-filling the edit form. */
export function formatOutcomes(o: Outcomes): string {
  return (
    [
      ['12+', o.critical],
      ['10+', o.hit],
      ['7-9', o.partial],
      ['6-', o.miss],
    ] as const
  )
    .filter(([, text]) => text)
    .map(([marker, text]) => `${marker}: ${text}`)
    .join('\n');
}
