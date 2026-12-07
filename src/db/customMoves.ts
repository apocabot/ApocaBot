import type { CustomMove } from '../engine/moves.js';
import { plainName, plainText } from '../engine/text.js';
import { UserError } from '../errors.js';

export const MAX_CUSTOM_MOVES = 100;

const COLUMNS = 'slug, name, roll, text, critical, hit, partial, miss';
export const MAX_MOVE_NAME = 80;

/** Name and texts as plain text (see engine/text.ts). Used on save and on read. */
export function cleanMove<T extends CustomMove>(m: T): T {
  const opt = (s: string | null | undefined) => (s ? plainText(s) || null : s);
  return {
    ...m,
    name: plainName(m.name, MAX_MOVE_NAME) || m.slug,
    text: plainText(m.text),
    critical: opt(m.critical),
    hit: opt(m.hit),
    partial: opt(m.partial),
    miss: opt(m.miss),
  };
}

export async function listCustomMoves(db: D1Database, campaignId: number): Promise<CustomMove[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS}, created_by FROM custom_moves WHERE campaign_id = ? ORDER BY name COLLATE NOCASE`)
    .bind(campaignId)
    .all<CustomMove>();
  return results.map(cleanMove);
}

export async function getCustomMove(db: D1Database, campaignId: number, slug: string): Promise<CustomMove | null> {
  const move = await db
    .prepare(`SELECT ${COLUMNS} FROM custom_moves WHERE campaign_id = ? AND slug = ?`)
    .bind(campaignId, slug)
    .first<CustomMove>();
  return move && cleanMove(move);
}

/** Creates a custom move, or replaces the one with `replacing` slug (which may rename it). */
export async function saveCustomMove(
  db: D1Database,
  campaignId: number,
  userId: string,
  move: CustomMove,
  replacing?: string,
): Promise<void> {
  move = cleanMove(move);
  const clash = await getCustomMove(db, campaignId, move.slug);
  if (clash && clash.slug !== replacing) {
    throw new UserError(`There's already a custom move called **${clash.name}**. Edit it with \`/custom-move edit\`.`);
  }
  const values = [
    move.name,
    move.roll,
    move.text,
    move.critical ?? null,
    move.hit ?? null,
    move.partial ?? null,
    move.miss ?? null,
  ];
  if (replacing) {
    const { meta } = await db
      .prepare(
        `UPDATE custom_moves SET slug = ?, name = ?, roll = ?, text = ?, critical = ?, hit = ?, partial = ?, miss = ?,
         updated_at = unixepoch() WHERE campaign_id = ? AND slug = ?`,
      )
      .bind(move.slug, ...values, campaignId, replacing)
      .run();
    if (!meta.changes) throw new UserError('That custom move was deleted while you were editing it.');
    return;
  }
  const { meta } = await db
    .prepare(
      `INSERT INTO custom_moves (campaign_id, slug, name, roll, text, critical, hit, partial, miss, created_by)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM custom_moves WHERE campaign_id = ?) < ?`,
    )
    .bind(campaignId, move.slug, ...values, userId, campaignId, MAX_CUSTOM_MOVES)
    .run();
  if (!meta.changes)
    throw new UserError(`This campaign already has ${MAX_CUSTOM_MOVES} custom moves. Delete one first.`);
}

export async function deleteCustomMove(db: D1Database, campaignId: number, slug: string): Promise<boolean> {
  const { meta } = await db
    .prepare('DELETE FROM custom_moves WHERE campaign_id = ? AND slug = ?')
    .bind(campaignId, slug)
    .run();
  return meta.changes > 0;
}
