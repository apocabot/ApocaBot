/**
 * Relations with named others (PCs or NPCs): Hx, Strings, Links, Giri, Debts, Influence.
 * Configured per game in YAML (see RelationSchema); stored per character in
 * feature_state.relations[relationId][side][key] = { name, value }.
 * Relations without sides use the side key "_".
 */
import type { Relation } from '../../schema/game.schema.js';
import { UserError } from '../errors.js';
import { plainName } from './text.js';

export interface RelationEntry {
  /** The name as first written ("Lucky"). */
  name: string;
  value: number;
}

export type RelationState = Record<string, Record<string, RelationEntry>>;

export const NO_SIDE = '_';
export const MAX_NAME = 60;
export const MAX_ENTRIES = 50;

export const relationKey = (name: string) => plainName(name, Infinity).toLowerCase();

/**
 * The key `name` is stored under in `list`: its relationKey, or for entries saved before names
 * were cleaned, the old form (trimmed, lower case). New entries get the relationKey.
 */
function keyIn(list: Record<string, RelationEntry> | undefined, name: string): string {
  const key = relationKey(name);
  const old = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return list && !(key in list) && old in list ? old : key;
}

export function sideOf(relation: Relation, side: string | undefined): string {
  if (!relation.sides) return NO_SIDE;
  const found = relation.sides.find((s) => s.id === side);
  if (!found) throw new UserError(`Pick a side: ${relation.sides.map((s) => s.label).join(' or ')}.`);
  return found.id;
}

export function sideLabel(relation: Relation, side: string): string | undefined {
  return relation.sides?.find((s) => s.id === side)?.label;
}

function cleanName(name: string): string {
  const n = plainName(name, Infinity);
  if (!n) throw new UserError('Give a name.');
  if (n.length > MAX_NAME) throw new UserError(`Names can be at most ${MAX_NAME} characters.`);
  return n;
}

export interface Adjustment {
  state: RelationState;
  name: string;
  /** Undefined when the entry didn't exist before. */
  before: number | undefined;
  /** Undefined when the entry was removed. */
  after: number | undefined;
  /** Set when the value hit overflow/underflow and wrapped. */
  wrapped?: { at: number; to: number; mark?: string };
}

/** Adds `delta` (number/count kinds) or sets/removes a flag (delta > 0 adds, < 0 removes). */
export function adjust(
  relation: Relation,
  current: RelationState | undefined,
  side: string,
  rawName: string,
  delta: number,
): Adjustment {
  const name = cleanName(rawName);
  const state = clone(current);
  const entries = (state[side] ??= {});
  const key = keyIn(entries, rawName);
  const existing = entries[key];
  const before = existing?.value;
  const display = (existing && plainName(existing.name, MAX_NAME)) || name;

  if (relation.kind === 'flag') {
    if (delta > 0) {
      if (existing) throw new UserError(alreadyFlagged(relation, side, display));
      guardSize(entries);
      entries[key] = { name: display, value: 1 };
      return { state, name: display, before, after: 1 };
    }
    if (!existing) throw new UserError(`${display} isn't on that list.`);
    delete entries[key];
    return { state, name: display, before, after: undefined };
  }

  if (relation.kind === 'count') {
    const have = before ?? 0;
    if (have + delta < 0) {
      throw new UserError(have ? `There are only ${have} with ${display}.` : `There are none with ${display}.`);
    }
    const after = have + delta;
    if (after === 0) delete entries[key];
    else {
      if (!existing) guardSize(entries);
      entries[key] = { name: display, value: after };
    }
    return { state, name: display, before, after: after || undefined };
  }

  // number
  if (!existing) guardSize(entries);
  let after = (before ?? 0) + delta;
  let wrapped: Adjustment['wrapped'];
  if (relation.overflow && delta > 0 && after >= relation.overflow.at) {
    wrapped = relation.overflow;
    after = relation.overflow.to;
  } else if (relation.underflow && delta < 0 && after <= relation.underflow.at) {
    wrapped = relation.underflow;
    after = relation.underflow.to;
  }
  if (relation.max !== undefined) after = Math.min(relation.max, after);
  if (relation.min !== undefined) after = Math.max(relation.min, after);
  entries[key] = { name: display, value: after };
  return { state, name: display, before, after, ...(wrapped ? { wrapped } : {}) };
}

/** Sets a number relation to a value (respecting min/max). */
export function setValue(
  relation: Relation,
  current: RelationState | undefined,
  side: string,
  rawName: string,
  value: number,
): Adjustment {
  if (relation.kind === 'flag') throw new UserError(`${relation.label} is on or off; use add or remove.`);
  if (relation.kind === 'count' && value < 0) throw new UserError(`${relation.label} can't be negative.`);
  if (relation.min !== undefined && value < relation.min)
    throw new UserError(`${relation.label} can't be below ${relation.min}.`);
  if (relation.max !== undefined && value > relation.max)
    throw new UserError(`${relation.label} can't be above ${relation.max}.`);
  const name = cleanName(rawName);
  const state = clone(current);
  const entries = (state[side] ??= {});
  const key = keyIn(entries, rawName);
  const existing = entries[key];
  const display = (existing && plainName(existing.name, MAX_NAME)) || name;
  if (relation.kind === 'count' && value === 0) {
    delete entries[key];
    return { state, name: display, before: existing?.value, after: undefined };
  }
  if (!existing) guardSize(entries);
  entries[key] = { name: display, value };
  return { state, name: display, before: existing?.value, after: value };
}

export function removeEntry(
  current: RelationState | undefined,
  side: string,
  rawName: string,
): { state: RelationState; name: string } {
  const key = keyIn(current?.[side], rawName);
  const state = clone(current);
  const entry = state[side]?.[key];
  if (!entry) throw new UserError(`${plainName(rawName, MAX_NAME)} isn't on that list.`);
  delete state[side]![key];
  return { state, name: plainName(entry.name, MAX_NAME) || entry.name };
}

/**
 * Puts an entry back as it was (Undo): `value` undefined removes it. No bounds or wrapping, since
 * the value was valid before.
 */
export function restoreEntry(
  current: RelationState | undefined,
  side: string,
  name: string,
  value: number | undefined,
): RelationState {
  const state = clone(current);
  const list = (state[side] ??= {});
  const key = keyIn(list, name);
  if (value === undefined) delete list[key];
  else list[key] = { name: list[key]?.name ?? plainName(name, MAX_NAME), value };
  return state;
}

export function entries(current: RelationState | undefined, side: string): RelationEntry[] {
  return Object.values(current?.[side] ?? {}).sort((a, b) => a.name.localeCompare(b.name));
}

export function findEntry(current: RelationState | undefined, side: string, name: string): RelationEntry | undefined {
  return current?.[side]?.[keyIn(current?.[side], name)];
}

/** "Hx+2", "Strings 3", or just the name for flags. */
export function formatEntry(relation: Relation, e: RelationEntry): string {
  // Names saved before they were cleaned may hold formatting.
  const name = plainName(e.name, MAX_NAME) || '?';
  if (relation.kind === 'flag') return name;
  if (relation.kind === 'count') return `${name} (${e.value})`;
  return `${name} ${e.value > 0 ? '+' : ''}${e.value}`;
}

function alreadyFlagged(relation: Relation, side: string, name: string): string {
  const label = sideLabel(relation, side);
  return `${name} is already on the "${label ?? relation.label}" list.`;
}

function guardSize(entries: Record<string, RelationEntry>) {
  if (Object.keys(entries).length >= MAX_ENTRIES) throw new UserError(`That list is full (${MAX_ENTRIES} names).`);
}

function clone(state: RelationState | undefined): RelationState {
  return Object.fromEntries(Object.entries(state ?? {}).map(([side, e]) => [side, { ...e }]));
}
