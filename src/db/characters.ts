import type { StatValues } from '../engine/sheet.js';
import type { FeatureState } from '../engine/state.js';
import { plainName } from '../engine/text.js';
import { UserError } from '../errors.js';

export const MAX_CHARACTER_NAME = 80;

/** A character name as saved: plain text (see engine/text.ts). Throws if nothing is left. */
export function characterName(name: string): string {
  const clean = plainName(name, MAX_CHARACTER_NAME);
  if (!clean) throw new UserError('Give your character a name with some letters or numbers in it.');
  return clean;
}

export interface Character {
  id: number;
  campaign_id: number;
  user_id: string;
  name: string;
  stats: StatValues;
  features: FeatureState;
  version: number;
}

interface Row extends Omit<Character, 'stats' | 'features'> {
  stats: string;
  feature_state: string;
}

const COLUMNS = 'id, campaign_id, user_id, name, stats, feature_state, version';
const fromRow = ({ feature_state, ...row }: Row): Character => ({
  ...row,
  name: plainName(row.name, MAX_CHARACTER_NAME) || 'Unnamed',
  stats: JSON.parse(row.stats) as StatValues,
  features: JSON.parse(feature_state) as FeatureState,
});

/** All characters in a campaign (for name suggestions). */
export async function listCharacters(db: D1Database, campaignId: number): Promise<Character[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM characters WHERE campaign_id = ? ORDER BY name COLLATE NOCASE`)
    .bind(campaignId)
    .all<Row>();
  return results.map(fromRow);
}

export async function getCharacter(db: D1Database, campaignId: number, userId: string): Promise<Character | null> {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM characters WHERE campaign_id = ? AND user_id = ?`)
    .bind(campaignId, userId)
    .first<Row>();
  return row ? fromRow(row) : null;
}

/** Create the player's character, replacing any existing one (and its gear and notes) in this campaign. */
export async function createCharacter(
  db: D1Database,
  campaignId: number,
  userId: string,
  name: string,
  stats: StatValues,
): Promise<Character> {
  const clearItems = db
    .prepare(
      'DELETE FROM character_items WHERE character_id IN (SELECT id FROM characters WHERE campaign_id = ? AND user_id = ?)',
    )
    .bind(campaignId, userId);
  const upsert = db
    .prepare(
      `INSERT INTO characters (campaign_id, user_id, name, stats) VALUES (?, ?, ?, ?)
       ON CONFLICT (campaign_id, user_id) DO UPDATE SET
         name = excluded.name, stats = excluded.stats, feature_state = '{}',
         version = version + 1, updated_at = unixepoch()
       RETURNING ${COLUMNS}`,
    )
    .bind(campaignId, userId, characterName(name), JSON.stringify(stats));
  const [, inserted] = await db.batch<Row>([clearItems, upsert]);
  return fromRow(inserted!.results[0]!);
}

export class ConcurrentUpdateError extends UserError {
  constructor() {
    super('That character was changed by another command at the same moment. Please try again.');
  }
}

/**
 * Read-modify-write a character with optimistic concurrency: the write only lands if nobody else
 * updated the character since we read it; otherwise re-read and re-apply (up to 3 attempts).
 * `change` returns the new fields plus any value to hand back to the caller, or throws to abort.
 */
export async function updateCharacter<T>(
  db: D1Database,
  campaignId: number,
  userId: string,
  change: (c: Character) => { name?: string; stats?: StatValues; features?: FeatureState; result: T },
): Promise<{ before: Character; after: Character; result: T } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await getCharacter(db, campaignId, userId);
    if (!before) return null;
    const { name, stats, features, result } = change(before);
    const row = await db
      .prepare(
        `UPDATE characters SET name = ?, stats = ?, feature_state = ?, version = version + 1, updated_at = unixepoch()
         WHERE id = ? AND version = ? RETURNING ${COLUMNS}`,
      )
      .bind(
        name === undefined ? before.name : characterName(name),
        JSON.stringify(stats ?? before.stats),
        JSON.stringify(features ?? before.features),
        before.id,
        before.version,
      )
      .first<Row>();
    if (row) return { before, after: fromRow(row), result };
  }
  throw new ConcurrentUpdateError();
}
