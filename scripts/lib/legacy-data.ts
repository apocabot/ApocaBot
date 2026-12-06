/**
 * Maps v1 (MongoDB `userData`) documents to v2 D1 rows. Pure: no Node APIs, so tests run it in the
 * Workers runtime. scripts/migrate-mongo.ts is the command-line wrapper.
 *
 * The report counts things and names reasons; it never contains IDs or player text, so it can be
 * shared. The SQL contains both and must stay out of the repo.
 */
import type { Game, Relation, Stat } from '../../schema/game.schema.js';
import { slugify } from '../../src/commands/customMove.js';
import { parseRoll, withDefaultDice } from '../../src/engine/dice.js';
import { isMoveRoll, normalizeCustomRoll, type CustomMove } from '../../src/engine/moves.js';
import { MAX_ENTRIES, MAX_NAME, NO_SIDE, relationKey, type RelationState } from '../../src/engine/relations.js';
import { defaultStats, trackMax, type StatValues } from '../../src/engine/sheet.js';
import { MAX_SPIKES, type SpikeState } from '../../src/engine/spikes.js';
import type { FeatureState } from '../../src/engine/state.js';
import { getGame, matchStat } from '../../src/games/index.js';
import { MAX_CUSTOM_MOVES } from '../../src/db/customMoves.js';
import { MAX_ITEMS } from '../../src/db/items.js';

/** One line of `mongoexport` output (extended JSON already parsed). */
export interface LegacyDoc {
  channel?: unknown;
  data?: unknown;
  updated?: unknown;
}

export interface MigrateOptions {
  /** Only channels updated at or after this time (unix seconds). */
  since?: number;
}

export interface Report {
  documents: number;
  campaigns: number;
  characters: number;
  gear: number;
  notes: number;
  customMoves: number;
  relationEntries: number;
  byGame: Record<string, { campaigns: number; characters: number; customMoves: number }>;
  /** Year of the channel's last v1 update → migrated campaigns and characters. */
  byYear: Record<string, { campaigns: number; characters: number }>;
  /** Whole records left out, by reason. */
  skipped: Record<string, number>;
  /** Values changed or dropped on the way in, by reason. */
  adjusted: Record<string, number>;
}

export interface MigrateResult {
  statements: string[];
  report: Report;
}

const SNOWFLAKE = /^\d{15,21}$/;
const MAX_CHARACTER_NAME = 80;
const MAX_MOVE_NAME = 80;
const UNNAMED = 'Unnamed';

/** v1 keys whose data moved to a relation side. Other relation keys (HX, LINKS...) match the relation id. */
const LEGACY_SIDES: Record<string, [relation: string, side: string]> = {
  OWEDTOME: ['debts', 'owed_to_you'],
  OWEDTOTHEM: ['debts', 'you_owe'],
  OVERME: ['influence', 'over_you'],
  OVERTHEM: ['influence', 'over_them'],
};
/** v1 keys holding a checks stat under another name. */
const LEGACY_CHECKS: Record<string, string> = { factions: 'marks' };
/** v1 keys with nothing to carry over. */
const DROPPED_CHARACTER_KEYS = new Set(['TEAM', 'PREP']);
const CHANNEL_KEYS = new Set(['GAME', 'PREFIX', 'gameIcon', 'COUNTER', 'CUSTOM', 'TEAM', 'PREP', 'EXP_ON_MISS']);

// --- SQL -------------------------------------------------------------------------------------

const sql = (v: string | number | null): string => {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(Math.trunc(v));
  return `'${v.replace(/\0/g, '').replace(/'/g, "''")}'`;
};
const campaignOf = (channel: string) =>
  `(SELECT campaign_id FROM campaign_channels WHERE channel_id = ${sql(channel)})`;

// --- Entry point -----------------------------------------------------------------------------

export function migrate(docs: LegacyDoc[], options: MigrateOptions = {}): MigrateResult {
  const report: Report = {
    documents: docs.length,
    campaigns: 0,
    characters: 0,
    gear: 0,
    notes: 0,
    customMoves: 0,
    relationEntries: 0,
    byGame: {},
    byYear: {},
    skipped: {},
    adjusted: {},
  };
  const skip = (reason: string, n = 1) => (report.skipped[reason] = (report.skipped[reason] ?? 0) + n);
  const adjust = (reason: string, n = 1) => (report.adjusted[reason] = (report.adjusted[reason] ?? 0) + n);
  const statements: string[] = [];
  const seen = new Set<string>();

  // Newest first, so a duplicated channel keeps its latest data.
  const ordered = docs
    .map((doc) => ({ doc, updated: toUnix(doc.updated) }))
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));

  for (const { doc, updated } of ordered) {
    if (doc.channel === 'COUNTER' || doc.channel === 'TESTCOUNTER') {
      skip('usage counter document');
      continue;
    }
    if (typeof doc.channel !== 'string' || !SNOWFLAKE.test(doc.channel)) {
      // v1 sometimes wrote the channel's data object into `channel` and left `data` null.
      skip('no channel ID (v1 stored the data in the wrong field)');
      continue;
    }
    const channel = doc.channel;
    const data = parseData(doc.data);
    if (!data) {
      skip('data missing or not a JSON object');
      continue;
    }
    if (updated === undefined) {
      skip('no valid `updated` time');
      continue;
    }
    if (options.since !== undefined && updated < options.since) {
      skip('last updated before the retention cutoff');
      continue;
    }
    const game = typeof data.GAME === 'string' ? getGame(data.GAME) : undefined;
    if (!game) {
      skip('no game set (or not a known game)');
      continue;
    }
    if (seen.has(channel)) {
      skip('duplicate channel (kept the most recent)');
      continue;
    }
    seen.add(channel);

    for (const key of Object.keys(data)) {
      if (!CHANNEL_KEYS.has(key) && !SNOWFLAKE.test(key)) adjust(`dropped unknown channel key ${safeKey(key)}`);
    }

    const state = campaignState(game, data, adjust);
    statements.push(
      `INSERT INTO campaigns (guild_id, game, state, created_at, updated_at) VALUES (NULL, ${sql(game.id)}, ${sql(
        JSON.stringify(state),
      )}, ${updated}, ${updated})`,
      `INSERT INTO campaign_channels (channel_id, campaign_id) VALUES (${sql(channel)}, last_insert_rowid())`,
    );
    const stats = (report.byGame[game.id] ??= { campaigns: 0, characters: 0, customMoves: 0 });
    const year = (report.byYear[String(new Date(updated * 1000).getUTCFullYear())] ??= { campaigns: 0, characters: 0 });
    report.campaigns++;
    stats.campaigns++;
    year.campaigns++;

    // Custom moves
    const moves = customMoves(game, data.CUSTOM, skip, adjust);
    for (const m of moves) {
      statements.push(
        `INSERT INTO custom_moves (campaign_id, slug, name, roll, text, critical, hit, partial, miss, created_by, created_at, updated_at) VALUES (${campaignOf(
          channel,
        )}, ${sql(m.slug)}, ${sql(m.name)}, ${sql(m.roll)}, ${sql(m.text)}, NULL, ${sql(m.hit ?? null)}, ${sql(
          m.partial ?? null,
        )}, ${sql(m.miss ?? null)}, 'v1', ${updated}, ${updated})`,
      );
    }
    report.customMoves += moves.length;
    stats.customMoves += moves.length;

    // Characters
    for (const [userId, raw] of Object.entries(data)) {
      if (!SNOWFLAKE.test(userId)) continue;
      if (!isObject(raw)) {
        skip('character is not an object');
        continue;
      }
      const c = mapCharacter(game, raw, adjust);
      if (!c) {
        skip('empty character (no name, default stats, nothing else)');
        continue;
      }
      const owner = `(SELECT id FROM characters WHERE campaign_id = ${campaignOf(channel)} AND user_id = ${sql(userId)})`;
      statements.push(
        `INSERT INTO characters (campaign_id, user_id, name, stats, feature_state, created_at, updated_at) VALUES (${campaignOf(
          channel,
        )}, ${sql(userId)}, ${sql(c.name)}, ${sql(JSON.stringify(c.stats))}, ${sql(
          JSON.stringify(c.features),
        )}, ${updated}, ${updated})`,
      );
      for (const [kind, list] of [
        ['gear', c.gear],
        ['note', c.notes],
      ] as const) {
        list.forEach((text, i) =>
          statements.push(
            `INSERT INTO character_items (character_id, kind, position, text) VALUES (${owner}, '${kind}', ${i + 1}, ${sql(text)})`,
          ),
        );
      }
      report.characters++;
      stats.characters++;
      year.characters++;
      report.gear += c.gear.length;
      report.notes += c.notes.length;
      report.relationEntries += c.relationEntries;
    }
  }
  return { statements, report };
}

// --- Campaign --------------------------------------------------------------------------------

function campaignState(game: Game, data: Record<string, unknown>, adjust: (r: string) => void) {
  const stats: StatValues = {};
  for (const key of ['TEAM', 'PREP']) {
    if (!(key in data)) continue;
    const stat = matchStat(game.campaign_stats, key);
    const n = toInt(data[key]);
    if (!stat || n === undefined) {
      adjust(`dropped channel ${key} (${stat ? 'not a number' : `not used by ${game.id}`})`);
      continue;
    }
    stats[stat.id] = clampNumber(game, stat, n, {}, adjust);
  }
  const options: Record<string, boolean> = {};
  if (data.EXP_ON_MISS === true) {
    if (game.on_miss?.optional) options.on_miss = true;
    else adjust(`dropped EXP_ON_MISS (${game.id} has no optional on-miss rule)`);
  }
  return { stats, options };
}

// --- Characters ------------------------------------------------------------------------------

interface MappedCharacter {
  name: string;
  stats: StatValues;
  features: FeatureState;
  gear: string[];
  notes: string[];
  relationEntries: number;
}

function mapCharacter(
  game: Game,
  raw: Record<string, unknown>,
  adjust: (reason: string) => void,
): MappedCharacter | undefined {
  const defaults = defaultStats(game);
  const stats: StatValues = { ...defaults };
  const relations: Record<string, RelationState> = {};
  let spikes: SpikeState | undefined;
  let relationEntries = 0;

  for (const [key, value] of Object.entries(raw)) {
    if (key === 'NAME' || key === 'GEAR' || key === 'NOTES' || key === 'SPIKE') continue;
    if (DROPPED_CHARACTER_KEYS.has(key)) {
      adjust(`dropped character ${key} (v1 kept a stray copy on the character)`);
      continue;
    }

    // Relations: HX, LINKS, GIRI, STRINGS, OWEDTOME, OWEDTOTHEM, OVERME, OVERTHEM
    const [relationId, side] = LEGACY_SIDES[key] ?? [key.toLowerCase(), NO_SIDE];
    const relation = game.relations.find((r) => r.id === relationId);
    if (relation && (side === NO_SIDE ? !relation.sides : relation.sides?.some((s) => s.id === side))) {
      const entries = relationSide(relation, key, value, adjust);
      if (Object.keys(entries).length) {
        (relations[relation.id] ??= {})[side] = entries;
        relationEntries += Object.keys(entries).length;
      }
      continue;
    }

    const stat = matchStat(game.stats, LEGACY_CHECKS[key] ?? key);
    if (!stat) {
      if (value !== null && value !== undefined) adjust(`dropped ${safeKey(key)} (not used by ${game.id})`);
      continue;
    }
    // The Veil's emotional states: [value, spikes].
    if (
      stat.type === 'modifier' &&
      stat.group === 'state' &&
      game.features.includes('spikes') &&
      Array.isArray(value)
    ) {
      const n = toInt(value[0]);
      if (n !== undefined) stats[stat.id] = n;
      const s = toInt(value[1]);
      if (s) (spikes ??= { spikes: {} }).spikes[stat.id] = Math.max(0, Math.min(MAX_SPIKES, s));
      continue;
    }
    const converted = convert(stat, value, adjust);
    if (converted !== undefined) stats[stat.id] = converted;
  }

  // Tracks whose max depends on another stat (Dungeon World XP) are checked once everything is set.
  for (const stat of game.stats) {
    const v = stats[stat.id];
    if (typeof v === 'number' && stat.type !== 'die' && stat.type !== 'checks') {
      stats[stat.id] = clampNumber(game, stat, v, stats, adjust);
    }
  }

  const spike = raw.SPIKE;
  if (Array.isArray(spike) && spike[1] === true && typeof spike[0] === 'string' && game.features.includes('spikes')) {
    const locked = matchStat(game.stats, spike[0]);
    if (locked && spikes?.spikes[locked.id]) spikes.locked = locked.id;
    else adjust('dropped a spike lock on a state with no spikes');
  }

  const name = typeof raw.NAME === 'string' ? raw.NAME.trim().replace(/\s+/g, ' ') : '';
  const gear = items(raw.GEAR, 'gear', adjust);
  const notes = items(raw.NOTES, 'notes', adjust);
  const touched =
    !!name ||
    gear.length > 0 ||
    notes.length > 0 ||
    relationEntries > 0 ||
    !!spikes ||
    Object.keys(stats).some((k) => JSON.stringify(stats[k]) !== JSON.stringify(defaults[k]));
  if (!touched) return undefined;

  if (!name) adjust(`blank character name (set to "${UNNAMED}")`);
  if (name.length > MAX_CHARACTER_NAME) adjust('character name shortened');
  const features: FeatureState = {};
  if (Object.keys(relations).length) features.relations = relations;
  if (spikes) features.spikes = spikes;
  return {
    name: name.slice(0, MAX_CHARACTER_NAME) || UNNAMED,
    stats,
    features,
    gear,
    notes,
    relationEntries,
  };
}

/** One stat value from v1's format to v2's. Undefined leaves the default. */
function convert(stat: Stat, value: unknown, adjust: (r: string) => void): StatValues[string] | undefined {
  if (value === null || value === undefined) return undefined;
  switch (stat.type) {
    case 'modifier':
    case 'counter':
    case 'track': {
      // Tracks were stored as "3 / 5" or "6 / 5 LVL UP!"; the first number is the value.
      const n = typeof value === 'string' ? toInt(/^\s*(-?\d+)/.exec(value)?.[1]) : toInt(value);
      if (n === undefined) adjust(`unreadable ${stat.type} value left at default`);
      return n;
    }
    case 'clock': {
      // "It's 9 o'clock" (Apocalypse World) or "It's 21:00." (The Sprawl): match the time to a label.
      const time = clockTime(String(value));
      const index = time === undefined ? -1 : stat.labels.findIndex((l) => clockTime(l) === time);
      if (index === -1) {
        adjust('unreadable harm clock left at default');
        return undefined;
      }
      return index;
    }
    case 'die': {
      const die = typeof value === 'string' ? value.trim().toLowerCase() : '';
      if (stat.choices.includes(die)) return die;
      // v1's unset damage die was the help text "!set dam+(d4 : d6 : ...)".
      if (!die.startsWith('!set')) adjust('unknown die size left unset');
      return undefined;
    }
    case 'checks': {
      const entries = typeof value === 'string' ? value.split(/\s+/) : Array.isArray(value) ? value : [];
      const marked: string[] = [];
      for (const e of entries) {
        if (typeof e !== 'string' || !e.trim()) continue;
        const id = stat.choices
          ? stat.choices.find((c) => c.id === e.trim().toLowerCase())?.id
          : e.trim().slice(0, 100);
        if (!id) adjust(`dropped an unknown ${stat.id} entry`);
        else if (!marked.some((m) => m.toLowerCase() === id.toLowerCase())) marked.push(id);
      }
      return marked;
    }
  }
}

function clampNumber(game: Game, stat: Stat, n: number, values: StatValues, adjust: (r: string) => void): number {
  let min: number | undefined;
  let max: number | undefined;
  if (stat.type === 'modifier' || stat.type === 'counter') ({ min, max } = stat);
  else if (stat.type === 'track') {
    min = stat.min;
    if (!stat.can_exceed) max = trackMax(game, stat, values);
  } else if (stat.type === 'clock') {
    min = 0;
    max = stat.labels.length - 1;
  }
  if (min !== undefined && n < min) {
    adjust(`${stat.type} below its minimum raised to it`);
    return min;
  }
  if (max !== undefined && n > max) {
    adjust(`${stat.type} above its maximum lowered to it`);
    return max;
  }
  return n;
}

function clockTime(text: string): string | undefined {
  const m = /It's (\d{1,2})(?::(\d{2}))?/i.exec(text);
  return m ? `${Number(m[1])}:${m[2] ?? '00'}` : undefined;
}

function relationSide(
  relation: Relation,
  key: string,
  value: unknown,
  adjust: (r: string) => void,
): Record<string, { name: string; value: number }> {
  // Influence (flag) was an array of names, often with '' placeholders; the rest were { name: number }.
  const pairs: [string, unknown][] = Array.isArray(value)
    ? value.map((name) => [name, 1])
    : isObject(value)
      ? Object.entries(value)
      : [];
  if (!Array.isArray(value) && !isObject(value) && value !== null && value !== undefined) {
    adjust(`dropped ${safeKey(key)} (not a list of names)`);
  }
  const out: Record<string, { name: string; value: number }> = {};
  for (const [rawName, rawValue] of pairs) {
    if (typeof rawName !== 'string' || !rawName.trim()) continue; // v1's '' placeholders
    const n = toInt(rawValue);
    if (n === undefined) {
      adjust(`dropped a ${relation.id} entry with no number`);
      continue;
    }
    if ((relation.kind === 'count' || relation.kind === 'flag') && n <= 0) continue;
    let name = rawName.trim().replace(/\s+/g, ' ');
    if (name.length > MAX_NAME) {
      name = name.slice(0, MAX_NAME);
      adjust(`${relation.id} name shortened`);
    }
    const k = relationKey(name);
    if (out[k]) {
      adjust(`merged duplicate ${relation.id} names`);
      continue;
    }
    if (Object.keys(out).length >= MAX_ENTRIES) {
      adjust(`dropped ${relation.id} entries over ${MAX_ENTRIES}`);
      break;
    }
    const bounded = Math.max(relation.min ?? -Infinity, Math.min(relation.max ?? Infinity, n));
    if (bounded !== n) adjust(`${relation.id} value moved into range`);
    out[k] = { name, value: relation.kind === 'flag' ? 1 : bounded };
  }
  return out;
}

function items(value: unknown, label: string, adjust: (r: string) => void): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    adjust(`dropped ${label} (not a list)`);
    return [];
  }
  const list = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  if (list.length < value.length) adjust(`dropped blank ${label} entries`);
  if (list.length > MAX_ITEMS) adjust(`dropped ${label} entries over ${MAX_ITEMS}`);
  return list.slice(0, MAX_ITEMS);
}

// --- Custom moves ----------------------------------------------------------------------------

const OUTCOME_PREFIX = { hit: /^On a 10\+,\s*/i, partial: /^On a 7-9,\s*/i, miss: /^On a 6-,\s*/i };
const OUTCOME_LABEL = { hit: '10+', partial: '7–9', miss: '6-' };

function customMoves(
  game: Game,
  value: unknown,
  skip: (r: string) => void,
  adjust: (r: string) => void,
): (CustomMove & { slug: string })[] {
  if (!isObject(value)) return [];
  const out: (CustomMove & { slug: string })[] = [];
  const slugs = new Set<string>();
  for (const raw of Object.values(value)) {
    if (!isObject(raw) || typeof raw.text !== 'string' || !raw.text.trim()) {
      skip('custom move with no text');
      continue;
    }
    if (out.length >= MAX_CUSTOM_MOVES) {
      skip(`custom moves over ${MAX_CUSTOM_MOVES} in one campaign`);
      continue;
    }
    // v1 upper-cased names when saving them.
    const rawName = typeof raw.name === 'string' && raw.name.trim() ? raw.name : String(raw.command ?? '');
    const name = titleCase(rawName.trim().replace(/\s+/g, ' ')).slice(0, MAX_MOVE_NAME);
    let slug = slugify(name) || slugify(String(raw.command ?? ''));
    if (!slug) {
      skip('custom move with no usable name');
      continue;
    }
    if (slugs.has(slug)) {
      let i = 2;
      while (slugs.has(`${slug}-${i}`)) i++;
      slug = `${slug}-${i}`;
      adjust('custom move renamed to avoid a duplicate');
    }
    slugs.add(slug);

    const roll = customRoll(game, raw.roll, adjust);
    const outcomes = {
      hit: outcome(raw.success, OUTCOME_PREFIX.hit),
      partial: outcome(raw.mixed, OUTCOME_PREFIX.partial),
      miss: outcome(raw.fail, OUTCOME_PREFIX.miss),
    };
    let text = raw.text.trim();
    const banded = roll !== '' && isMoveRoll(withDefaultDice(parseRoll(roll)));
    const hasOutcomes = Object.values(outcomes).some(Boolean);
    if (hasOutcomes && !banded) {
      // v2 shows outcome bands only for 2d6 rolls; keep the text in the move instead.
      text +=
        '\n\n' +
        (Object.keys(outcomes) as (keyof typeof outcomes)[])
          .filter((k) => outcomes[k])
          .map((k) => `**${OUTCOME_LABEL[k]}:** ${outcomes[k]}`)
          .join('\n');
      adjust('custom move outcomes moved into its text (roll is not 2d6)');
    }
    out.push({ slug, name, roll, text, ...(banded ? outcomes : {}) });
  }
  return out;
}

/** v1 rolls look like "2d6 +cool", "1d8 +str" or "0d6" (people used 0 dice for text-only moves). */
function customRoll(game: Game, value: unknown, adjust: (r: string) => void): string {
  const m = typeof value === 'string' ? /^\s*(\d+)d(\d+)\s*(?:\+\s*([a-z]+))?\s*$/i.exec(value) : null;
  if (!m) {
    adjust('custom move with an unreadable roll made text-only');
    return '';
  }
  const [, count, sides, stat] = m;
  if (Number(count) === 0 || Number(sides) === 0) return '';
  const dice = `${Number(count)}d${Number(sides)}`;
  try {
    return normalizeCustomRoll(game, stat ? `${dice}+${stat}` : dice);
  } catch {
    try {
      const plain = normalizeCustomRoll(game, dice);
      adjust('custom move roll lost a stat the game does not have');
      return plain;
    } catch {
      adjust('custom move with an unusable roll made text-only');
      return '';
    }
  }
}

function outcome(value: unknown, prefix: RegExp): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(prefix, '').trim();
  return text && text !== 'undefined' ? text : undefined;
}

// --- Helpers ---------------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseData(data: unknown): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Unix seconds from a number, a numeric string or extended JSON ({ $numberLong }, { $date }). */
export function toUnix(v: unknown): number | undefined {
  let n: number | undefined;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^\d+$/.test(v)) n = Number(v);
  else if (isObject(v) && typeof v.$numberLong === 'string') n = Number(v.$numberLong);
  else if (isObject(v) && v.$date !== undefined) {
    const d = v.$date;
    n = typeof d === 'string' ? Date.parse(d) : isObject(d) ? Number(d.$numberLong) : Number(d);
  }
  if (n === undefined || !Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n > 1e11 ? n / 1000 : n);
}

function toInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (_, pre: string, ch: string) => pre + ch.toUpperCase());
}

/** Key names for the report: v1's own key words only, never anything that could be player text. */
function safeKey(key: string): string {
  return /^[A-Za-z_]{1,20}$/.test(key) ? key : '(other key)';
}

/** Markdown report: counts and reasons only. */
export function formatReport(r: Report, options: MigrateOptions = {}): string {
  const table = (rows: [string, ...(string | number)[]][]) => rows.map((row) => `| ${row.join(' | ')} |`).join('\n');
  const sorted = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]);
  return [
    '# v1 → v2 migration report',
    '',
    options.since !== undefined
      ? `Retention cutoff: channels updated on or after ${new Date(options.since * 1000).toISOString().slice(0, 10)}.`
      : 'Retention cutoff: none (every channel with a game).',
    '',
    `| Documents read | ${r.documents} |`,
    '| --- | --- |',
    table([
      ['Campaigns (one per channel)', r.campaigns],
      ['Characters', r.characters],
      ['Gear items', r.gear],
      ['Notes', r.notes],
      ['Custom moves', r.customMoves],
      ['Relation entries (Hx, Strings, Debts...)', r.relationEntries],
    ]),
    '',
    '## By game',
    '',
    '| Game | Campaigns | Characters | Custom moves |',
    '| --- | --- | --- | --- |',
    table(
      Object.entries(r.byGame)
        .sort((a, b) => b[1].campaigns - a[1].campaigns)
        .map(([g, s]) => [g, s.campaigns, s.characters, s.customMoves]),
    ),
    '',
    '## By year of last v1 update',
    '',
    '| Year | Campaigns | Characters |',
    '| --- | --- | --- |',
    table(
      Object.entries(r.byYear)
        .sort()
        .map(([y, s]) => [y, s.campaigns, s.characters]),
    ),
    '',
    '## Skipped records',
    '',
    '| Reason | Count |',
    '| --- | --- |',
    table(sorted(r.skipped)),
    '',
    '## Values adjusted or dropped',
    '',
    '| Reason | Count |',
    '| --- | --- |',
    table(sorted(r.adjusted)),
    '',
  ].join('\n');
}
