/**
 * Character stats: defaults, parsing "str+1 hp 19 dam d8"-style input, applying set/shift with
 * each stat type's rules, and rendering a sheet. Pure functions over the game definition.
 */
import type { Game, Stat } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import { findStat } from '../games/index.js';

export type StatValues = Record<string, number | string>;

export function defaultStats(game: Game): StatValues {
  return Object.fromEntries(game.stats.map((s) => [s.id, defaultOf(s)]));
}

function defaultOf(stat: Stat): number | string {
  return stat.type === 'die' ? (stat.default ?? '') : stat.default;
}

/** A stat's current value, falling back to its default (covers stats added to a game later). */
export function statValue(game: Game, values: StatValues, id: string): number | string | undefined {
  const stat = game.stats.find((s) => s.id === id);
  if (!stat) return undefined;
  const v = values[id];
  if (stat.type === 'die') return typeof v === 'string' && v ? v : undefined;
  return typeof v === 'number' ? v : defaultOf(stat);
}

export function trackMax(game: Game, stat: Extract<Stat, { type: 'track' }>, values: StatValues): number {
  if (typeof stat.max === 'number') return stat.max;
  const base = statValue(game, values, stat.max.stat);
  return (typeof base === 'number' ? base : 0) + stat.max.plus;
}

export class SheetError extends UserError {}

export interface Assignment {
  token: string;
  value: string;
}

/**
 * Parses "str+1 dex=-2, hp 19 dam d8 xp: 3" into assignments. Separators between a stat and its
 * value may be nothing, =, : or spaces; pairs may be separated by spaces, commas or semicolons.
 */
export function parseAssignments(input: string): Assignment[] {
  const re = /\s*([a-z][a-z0-9_]*)\s*[=:]?\s*([+-]?\s*\d+|d\d+)\s*[,;]?/iy;
  const out: Assignment[] = [];
  let pos = 0;
  const src = input.trim();
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new SheetError(`I couldn't read \`${src.slice(pos).trim()}\`.`);
    out.push({ token: m[1]!, value: m[2]!.replace(/\s+/g, '') });
    pos = re.lastIndex;
  }
  if (!out.length) throw new SheetError('Tell me which stats to change.');
  return out;
}

export interface Change {
  stat: Stat;
  from: number | string | undefined;
  to: number | string;
  note?: string;
}

export interface ApplyResult {
  values: StatValues;
  changes: Change[];
}

/** /stat set: assign values. Throws SheetError on any invalid assignment (nothing is applied). */
export function applySet(game: Game, current: StatValues, assignments: Assignment[]): ApplyResult {
  const values = { ...current };
  const resolved = assignments.map((a) => ({ stat: resolveStat(game, a.token), value: a.value }));
  const changes: Change[] = [];
  // Set non-track stats first so a track's max (e.g. XP from Level) sees the new values.
  for (const { stat, value } of [...resolved].sort((a, b) => rank(a.stat) - rank(b.stat))) {
    const from = statValue(game, values, stat.id);
    if (stat.type === 'die') {
      const die = value.toLowerCase();
      if (!stat.choices.includes(die)) {
        throw new SheetError(`${stat.label} must be one of ${stat.choices.join(', ')}.`);
      }
      values[stat.id] = die;
    } else {
      if (!/^[+-]?\d+$/.test(value)) throw new SheetError(`${stat.label} must be a whole number.`);
      const n = Number(value);
      const [min, max] = bounds(game, stat, values);
      if (n < min || n > max) throw new SheetError(`${stat.label} must be ${describeBounds(min, max)}.`);
      values[stat.id] = n;
    }
    changes.push({ stat, from, to: values[stat.id]! });
  }
  return { values, changes: orderLike(game, changes) };
}

/** /stat shift: add to numeric stats, clamping to their bounds (and saying so). */
export function applyShift(game: Game, current: StatValues, assignments: Assignment[]): ApplyResult {
  const values = { ...current };
  const resolved = assignments.map((a) => ({ stat: resolveStat(game, a.token), value: a.value }));
  const changes: Change[] = [];
  for (const { stat, value } of [...resolved].sort((a, b) => rank(a.stat) - rank(b.stat))) {
    if (stat.type === 'die') throw new SheetError(`${stat.label} is a die; use /stat set to change it.`);
    if (!/^[+-]\d+$/.test(value))
      throw new SheetError(`Shift by a signed amount, like \`${stat.id}+1\` or \`${stat.id}-2\`.`);
    const from = statValue(game, values, stat.id) as number;
    const [min, max] = bounds(game, stat, values);
    const wanted = from + Number(value);
    const to = Math.min(max, Math.max(min, wanted));
    values[stat.id] = to;
    changes.push({ stat, from, to, ...(to !== wanted ? { note: `capped at ${to}` } : {}) });
  }
  return { values, changes: orderLike(game, changes) };
}

function resolveStat(game: Game, token: string): Stat {
  const stat = findStat(game, token);
  if (!stat) {
    throw new SheetError(
      `${game.name} has no stat \`${token}\`. Its stats are: ${game.stats.map((s) => s.id).join(', ')}.`,
    );
  }
  return stat;
}

const rank = (s: Stat) => (s.type === 'track' ? 1 : 0);
const orderLike = (game: Game, changes: Change[]) =>
  [...changes].sort((a, b) => game.stats.indexOf(a.stat) - game.stats.indexOf(b.stat));

function bounds(game: Game, stat: Exclude<Stat, { type: 'die' }>, values: StatValues): [number, number] {
  if (stat.type === 'track') return [stat.min, stat.can_exceed ? Infinity : trackMax(game, stat, values)];
  return [stat.min ?? -Infinity, stat.max ?? Infinity];
}

function describeBounds(min: number, max: number): string {
  if (max === Infinity) return `at least ${min}`;
  if (min === -Infinity) return `at most ${max}`;
  return `between ${min} and ${max}`;
}

/** Display form of a stat value, e.g. "+1", "d8", "3 / 8 · Level up!", "—" when unset. */
export function formatStat(game: Game, stat: Stat, values: StatValues): string {
  const v = statValue(game, values, stat.id);
  if (v === undefined || v === '') return '—';
  if (stat.type === 'modifier') return signed(v as number);
  if (stat.type === 'track') {
    const max = trackMax(game, stat, values);
    return `${v} / ${max}${stat.full_note && (v as number) >= max ? ` · ${stat.full_note}` : ''}`;
  }
  return String(v);
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/** Sheet body: modifiers on one line, then one line per other stat. */
export function renderSheet(game: Game, values: StatValues): string {
  const mods = game.stats.filter((s) => s.type === 'modifier');
  const others = game.stats.filter((s) => s.type !== 'modifier');
  return [
    ...(mods.length ? [mods.map((s) => `**${s.label}** ${formatStat(game, s, values)}`).join(' · ')] : []),
    ...others.map((s) => `**${s.label}:** ${formatStat(game, s, values)}`),
  ].join('\n');
}

export function describeChange(game: Game, c: Change, before: StatValues, after: StatValues): string {
  const show = (vals: StatValues) => formatStat(game, c.stat, vals);
  return `**${c.stat.label}:** ${show(before)} → ${show(after)}${c.note ? ` (${c.note})` : ''}`;
}
