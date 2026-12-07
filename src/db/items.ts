/**
 * Gear and notes: ordered lists on a character. Positions are kept dense (1..n) so players can
 * refer to items by the number they see. Multi-step changes run in one D1 batch (a transaction).
 */
import { plainText } from '../engine/text.js';
import { UserError } from '../errors.js';

export type ItemKind = 'gear' | 'note';

export interface Item {
  id: number;
  position: number;
  text: string;
}

export const MAX_ITEMS = 50;

const clean = (item: Item): Item => ({ ...item, text: plainText(item.text) });

/** An entry's text as saved (see engine/text.ts). Throws if nothing is left. */
function itemText(text: string): string {
  const clean = plainText(text);
  if (!clean) throw new UserError('That entry is empty once formatting is taken out.');
  return clean;
}

export async function listItems(db: D1Database, characterId: number, kind: ItemKind): Promise<Item[]> {
  const { results } = await db
    .prepare('SELECT id, position, text FROM character_items WHERE character_id = ? AND kind = ? ORDER BY position')
    .bind(characterId, kind)
    .all<Item>();
  return results.map(clean);
}

export async function addItem(db: D1Database, characterId: number, kind: ItemKind, text: string): Promise<Item> {
  const item = await db
    .prepare(
      `INSERT INTO character_items (character_id, kind, position, text)
       SELECT ?1, ?2, COALESCE(MAX(position), 0) + 1, ?3 FROM character_items WHERE character_id = ?1 AND kind = ?2
       HAVING COUNT(*) < ?4
       RETURNING id, position, text`,
    )
    .bind(characterId, kind, itemText(text), MAX_ITEMS)
    .first<Item>();
  if (!item) throw new UserError(`That list is full (${MAX_ITEMS} entries). Remove something first.`);
  return item;
}

/** Replaces a character's whole list of one kind (the sheet's Edit gear / Edit notes form). */
export async function replaceItems(
  db: D1Database,
  characterId: number,
  kind: ItemKind,
  texts: string[],
): Promise<void> {
  const cleaned = texts.map(plainText).filter(Boolean);
  await db.batch([
    db.prepare('DELETE FROM character_items WHERE character_id = ? AND kind = ?').bind(characterId, kind),
    ...cleaned.map((text, i) =>
      db
        .prepare('INSERT INTO character_items (character_id, kind, position, text) VALUES (?, ?, ?, ?)')
        .bind(characterId, kind, i + 1, text),
    ),
  ]);
}

export async function removeItem(db: D1Database, characterId: number, kind: ItemKind, position: number): Promise<Item> {
  return removeFound(db, characterId, kind, await requireItem(db, characterId, kind, position));
}

/**
 * Deletes an item found earlier and closes the gap. Only shifts if this request did the delete
 * (changes() > 0), so two removals of the same item can't shift the list twice.
 */
export async function removeFound(db: D1Database, characterId: number, kind: ItemKind, item: Item): Promise<Item> {
  const [deleted] = await db.batch([
    db.prepare('DELETE FROM character_items WHERE id = ? AND position = ?').bind(item.id, item.position),
    db
      .prepare(
        'UPDATE character_items SET position = position - 1 WHERE character_id = ? AND kind = ? AND position > ? AND changes() > 0',
      )
      .bind(characterId, kind, item.position),
  ]);
  if (!deleted!.meta.changes) throw new UserError('That list just changed. Check it and try again.');
  return item;
}

export async function editItem(
  db: D1Database,
  characterId: number,
  kind: ItemKind,
  position: number,
  text: string,
): Promise<Item> {
  const item = await requireItem(db, characterId, kind, position);
  const saved = itemText(text);
  await db.prepare('UPDATE character_items SET text = ? WHERE id = ?').bind(saved, item.id).run();
  return { ...item, text: saved };
}

/** Moves the item at `from` to `to`; the items in between shift by one. */
export async function moveItem(
  db: D1Database,
  characterId: number,
  kind: ItemKind,
  from: number,
  to: number,
): Promise<Item> {
  const item = await requireItem(db, characterId, kind, from);
  const count = (await listItems(db, characterId, kind)).length;
  if (to < 1 || to > count) throw new UserError(`Pick a position from 1 to ${count}.`);
  if (from === to) return item;
  const [lo, hi, delta] = from < to ? [from + 1, to, -1] : [to, from - 1, 1];
  // Both statements only run if the item is still where we found it (a concurrent change may have moved it).
  const [, placed] = await db.batch([
    db
      .prepare(
        `UPDATE character_items SET position = position + ? WHERE character_id = ? AND kind = ? AND position BETWEEN ? AND ?
         AND EXISTS (SELECT 1 FROM character_items WHERE id = ? AND position = ?)`,
      )
      .bind(delta, characterId, kind, lo, hi, item.id, from),
    db.prepare('UPDATE character_items SET position = ? WHERE id = ? AND position = ?').bind(to, item.id, from),
  ]);
  if (!placed!.meta.changes) throw new UserError('That list just changed. Check it and try again.');
  return { ...item, position: to };
}

export async function clearItems(db: D1Database, characterId: number, kind: ItemKind): Promise<number> {
  const { meta } = await db
    .prepare('DELETE FROM character_items WHERE character_id = ? AND kind = ?')
    .bind(characterId, kind)
    .run();
  return meta.changes;
}

async function requireItem(db: D1Database, characterId: number, kind: ItemKind, position: number): Promise<Item> {
  const item = await db
    .prepare('SELECT id, position, text FROM character_items WHERE character_id = ? AND kind = ? AND position = ?')
    .bind(characterId, kind, position)
    .first<Item>();
  if (item) return clean(item);
  const count = (await listItems(db, characterId, kind)).length;
  throw new UserError(
    count ? `There's no number ${position}. Pick a number from 1 to ${count}.` : 'That list is empty.',
  );
}
