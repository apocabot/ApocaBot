/**
 * Stats: defaults, parsing "str+1 hp 19 dam d8"-style input, applying set/shift/mark with each stat
 * type's rules, and rendering. Pure functions over a "scope": a game's character stats, or (with
 * the same functions) its campaign-wide stats such as Masks Team.
 */
import type { Game, Stat } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import { matchStat } from '../games/index.js';
import { plainName } from './text.js';

export type StatValue = number | string | string[];
export type StatValues = Record<string, StatValue>;

/** A set of stats with a name for messages. A Game is a scope for its character stats. */
export type Scope = Pick<Game, 'name' | 'stats'>;

export const campaignScope = (game: Game): Scope => ({ name: `${game.name} campaign`, stats: game.campaign_stats });

type Checks = Extract<Stat, { type: 'checks' }>;
type Track = Extract<Stat, { type: 'track' }>;

export function defaultStats(scope: Scope): StatValues {
  return Object.fromEntries(scope.stats.map((s) => [s.id, defaultOf(s)]));
}

function defaultOf(stat: Stat): StatValue {
  if (stat.type === 'die') return stat.default ?? '';
  if (stat.type === 'checks') return [];
  return stat.default;
}

/** A stat's current value, falling back to its default (covers stats added to a game later). */
export function statValue(scope: Scope, values: StatValues, id: string): StatValue | undefined {
  const stat = scope.stats.find((s) => s.id === id);
  if (!stat) return undefined;
  const v = values[id];
  if (stat.type === 'die') return typeof v === 'string' && v ? v : undefined;
  if (stat.type === 'checks') return Array.isArray(v) ? [...v] : [];
  return typeof v === 'number' ? v : (defaultOf(stat) as number);
}

/** Numeric value (checks count their marks), for rolls and bounds. */
export function numericValue(scope: Scope, values: StatValues, id: string): number | undefined {
  const v = statValue(scope, values, id);
  if (Array.isArray(v)) return v.length;
  return typeof v === 'number' ? v : undefined;
}

export function trackMax(scope: Scope, stat: Track, values: StatValues): number {
  if (typeof stat.max === 'number') return stat.max;
  return (numericValue(scope, values, stat.max.stat) ?? 0) + stat.max.plus;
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
  from: StatValue | undefined;
  to: StatValue;
  note?: string;
}

export interface ApplyResult {
  values: StatValues;
  changes: Change[];
}

/** /stat set: assign values. Throws SheetError on any invalid assignment (nothing is applied). */
export function applySet(scope: Scope, current: StatValues, assignments: Assignment[]): ApplyResult {
  const values = { ...current };
  const resolved = assignments.map((a) => ({ stat: resolveStat(scope, a.token), value: a.value }));
  const changes: Change[] = [];
  // Set non-track stats first so a track's max (e.g. XP from Level) sees the new values.
  for (const { stat, value } of [...resolved].sort((a, b) => rank(a.stat) - rank(b.stat))) {
    const from = statValue(scope, values, stat.id);
    if (stat.type === 'checks') throw new SheetError(`Use \`/mark\` and \`/clear\` for ${stat.label}.`);
    if (stat.type === 'die') {
      const die = value.toLowerCase();
      if (!stat.choices.includes(die)) throw new SheetError(`${stat.label} must be one of ${stat.choices.join(', ')}.`);
      values[stat.id] = die;
    } else {
      if (!/^[+-]?\d+$/.test(value)) throw new SheetError(`${stat.label} must be a whole number.`);
      const n = Number(value);
      const [min, max] = bounds(scope, stat, values);
      if (n < min || n > max) throw new SheetError(`${stat.label} must be ${describeBounds(min, max)}.`);
      values[stat.id] = n;
    }
    changes.push({ stat, from, to: values[stat.id]! });
  }
  return { values, changes: orderLike(scope, changes) };
}

/** /stat shift: add to numeric stats, clamping to their bounds (and saying so). */
export function applyShift(scope: Scope, current: StatValues, assignments: Assignment[]): ApplyResult {
  const values = { ...current };
  const resolved = assignments.map((a) => ({ stat: resolveStat(scope, a.token), value: a.value }));
  const changes: Change[] = [];
  for (const { stat, value } of [...resolved].sort((a, b) => rank(a.stat) - rank(b.stat))) {
    if (stat.type === 'die') throw new SheetError(`${stat.label} is a die; use /stat set to change it.`);
    if (stat.type === 'checks') throw new SheetError(`Use \`/mark\` and \`/clear\` for ${stat.label}.`);
    if (!/^[+-]\d+$/.test(value))
      throw new SheetError(`Shift by a signed amount, like \`${stat.id}+1\` or \`${stat.id}-2\`.`);
    changes.push(shiftOne(scope, values, stat, Number(value)));
  }
  return { values, changes: orderLike(scope, changes) };
}

/** Adds `by` to one numeric stat in `values` (mutating it), clamped, and describes the change. */
export function shiftOne(scope: Scope, values: StatValues, stat: Stat, by: number): Change {
  if (stat.type === 'die' || stat.type === 'checks') throw new SheetError(`${stat.label} can't be shifted.`);
  const from = numericValue(scope, values, stat.id)!;
  const [min, max] = bounds(scope, stat, values);
  const wanted = from + by;
  const to = Math.min(max, Math.max(min, wanted));
  values[stat.id] = to;
  const capped = to !== wanted;
  const note = capped
    ? [`capped at ${to}`, 'cap_note' in stat ? stat.cap_note : undefined].filter(Boolean).join('. ')
    : undefined;
  return { stat, from, to, ...(note ? { note } : {}) };
}

function resolveStat(scope: Scope, token: string): Stat {
  const stat = matchStat(scope.stats, token);
  if (!stat) {
    throw new SheetError(
      `${scope.name} has no stat \`${token}\`. Its stats are: ${scope.stats.map((s) => s.id).join(', ')}.`,
    );
  }
  return stat;
}

const rank = (s: Stat) => (s.type === 'track' ? 1 : 0);
const orderLike = (scope: Scope, changes: Change[]) =>
  [...changes].sort((a, b) => scope.stats.indexOf(a.stat) - scope.stats.indexOf(b.stat));

function bounds(scope: Scope, stat: Exclude<Stat, { type: 'die' | 'checks' }>, values: StatValues): [number, number] {
  if (stat.type === 'track') return [stat.min, stat.can_exceed ? Infinity : trackMax(scope, stat, values)];
  if (stat.type === 'clock') return [0, stat.labels.length - 1];
  return [stat.min ?? -Infinity, stat.max ?? Infinity];
}

function describeBounds(min: number, max: number): string {
  if (max === Infinity) return `at least ${min}`;
  if (min === -Infinity) return `at most ${max}`;
  return `between ${min} and ${max}`;
}

// --- Checks: boxes to mark (fixed choices) or free-text entries ------------------------------

/** The choice a token refers to (by id or label), or undefined for free-text checks. */
export function findChoice(stat: Checks, token: string) {
  const t = token.trim().toLowerCase();
  return stat.choices?.find((c) => c.id === t || c.label.toLowerCase() === t);
}

export interface CheckResult {
  values: StatValues;
  message: string;
}

export function markCheck(scope: Scope, current: StatValues, stat: Checks, entry: string): CheckResult {
  const values = { ...current };
  const marked = (statValue(scope, values, stat.id) as string[]) ?? [];
  let id: string;
  let label: string;
  if (stat.choices) {
    const choice = findChoice(stat, entry);
    if (!choice) throw new SheetError(`${stat.label} are: ${stat.choices.map((c) => c.label).join(', ')}.`);
    ({ id, label } = choice);
  } else {
    id = label = plainName(entry, 100);
    if (!id) throw new SheetError(`Write the ${stat.label.toLowerCase()} to mark.`);
  }
  if (marked.some((m) => m.toLowerCase() === id.toLowerCase())) {
    throw new SheetError(`${label} is already marked.`);
  }
  values[stat.id] = [...marked, id];
  const full =
    stat.choices && stat.full_note && stat.choices.every((c) => (values[stat.id] as string[]).includes(c.id));
  return { values, message: `Marked ${label}.${full ? ` ${stat.full_note}` : ''}` };
}

export function clearCheck(scope: Scope, current: StatValues, stat: Checks, entry: string | 'all'): CheckResult {
  const values = { ...current };
  const marked = (statValue(scope, values, stat.id) as string[]) ?? [];
  if (entry === 'all') {
    values[stat.id] = [];
    return {
      values,
      message: marked.length
        ? `Cleared all ${stat.label.toLowerCase()}.`
        : `No ${stat.label.toLowerCase()} were marked.`,
    };
  }
  const id = stat.choices ? findChoice(stat, entry)?.id : entry.trim();
  // Free text is saved cleaned (older entries may not be), so compare both forms.
  const same = (m: string) =>
    m.toLowerCase() === id?.toLowerCase() ||
    (!stat.choices && !!id && plainName(m, 100).toLowerCase() === plainName(id, 100).toLowerCase());
  const found = marked.find(same);
  if (!found) throw new SheetError(`${checkLabel(stat, entry)} isn't marked.`);
  values[stat.id] = marked.filter((m) => m !== found);
  return { values, message: `Cleared ${checkLabel(stat, found)}.` };
}

export function checkLabel(stat: Checks, id: string): string {
  return findChoice(stat, id)?.label ?? id;
}

// --- Display ---------------------------------------------------------------------------------

/** Display form of a stat value, e.g. "+1", "d8", "3 / 8 · Level up!", "It's 9 o'clock", "—". */
export function formatStat(scope: Scope, stat: Stat, values: StatValues): string {
  const v = statValue(scope, values, stat.id);
  if (v === undefined || v === '') return '—';
  switch (stat.type) {
    case 'modifier':
      return signed(v as number);
    case 'clock':
      return stat.labels[Math.min(v as number, stat.labels.length - 1)]!;
    case 'checks': {
      const marked = v as string[];
      if (!marked.length) return '—';
      const full = stat.choices && stat.full_note && stat.choices.every((c) => marked.includes(c.id));
      // Free-text entries saved before they were cleaned may hold formatting.
      const label = (m: string) => (stat.choices ? checkLabel(stat, m) : plainName(m, 100));
      return marked.map(label).join(', ') + (full ? ` · ${stat.full_note}` : '');
    }
    case 'track': {
      const n = v as number;
      const max = trackMax(scope, stat, values);
      const note = thresholdNote(stat.notes, n) ?? (stat.full_note && n >= max ? stat.full_note : undefined);
      return `${n} / ${max}${note ? ` (${note})` : ''}`;
    }
    default:
      return String(v);
  }
}

function thresholdNote(notes: Record<string, string> | undefined, n: number): string | undefined {
  if (!notes) return undefined;
  const hits = Object.keys(notes)
    .map(Number)
    .filter((k) => n >= k)
    .sort((a, b) => b - a);
  return hits.length ? notes[String(hits[0])] : undefined;
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/**
 * Sheet body: modifiers on one line, then short values (counters, tracks, dice) on one line, then
 * one line each for long values (harm clocks, conditions). `decorate` adds to a modifier's value.
 */
export function renderSheet(scope: Scope, values: StatValues, decorate: (s: Stat) => string = () => ''): string {
  const short = (s: Stat) => s.type === 'counter' || s.type === 'track' || s.type === 'die';
  const inline = (stats: Stat[], extra: (s: Stat) => string = () => '') =>
    stats.length ? [stats.map((s) => `**${s.label}** ${formatStat(scope, s, values)}${extra(s)}`).join(' · ')] : [];
  return [
    ...inline(
      scope.stats.filter((s) => s.type === 'modifier'),
      decorate,
    ),
    ...inline(scope.stats.filter(short)),
    ...scope.stats
      .filter((s) => s.type !== 'modifier' && !short(s))
      .map((s) => `**${s.label}:** ${formatStat(scope, s, values)}`),
  ].join('\n');
}

export function describeChange(scope: Scope, c: Change, before: StatValues, after: StatValues): string {
  const show = (vals: StatValues) => formatStat(scope, c.stat, vals);
  return `**${c.stat.label}:** ${show(before)} → ${show(after)}${c.note ? ` (${c.note})` : ''}`;
}
