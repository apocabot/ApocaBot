/**
 * A character's favorite moves: the game's non-basic moves and the campaign's custom moves they
 * use most, shown on their sheet as a "Your moves" menu and listed first by /move.
 * Stored in feature_state.favorites as move refs: a game move id, or "custom:<slug>".
 */
import type { Game, Move } from '../../schema/game.schema.js';
import type { CustomMove } from './moves.js';

/** Custom move refs carry this prefix (the same as /move's autocomplete values). */
const CUSTOM = 'custom:';
/** A menu holds at most 25 options. */
export const MAX_FAVORITES = 25;

export type MoveChoice = { ref: string; name: string } & (
  { kind: 'game'; move: Move } | { kind: 'custom'; move: CustomMove }
);

/** Everything a character can pick: the game's moves outside its first (basic) category, then custom moves. */
export function favoriteCandidates(game: Game, customMoves: CustomMove[]): MoveChoice[] {
  const basic = game.categories[0]?.id;
  return [
    ...game.moves
      .filter((m) => m.category !== basic)
      .map((m): MoveChoice => ({ ref: m.id, name: m.name, kind: 'game', move: m })),
    ...customMoves.map((m): MoveChoice => ({ ref: `${CUSTOM}${m.slug}`, name: m.name, kind: 'custom', move: m })),
  ];
}

/**
 * The candidates for the form's menu: all of them if they fit, otherwise the current favorites
 * plus as many others as fit, in their usual order.
 */
export function favoriteOptions(candidates: MoveChoice[], current: string[]): MoveChoice[] {
  if (candidates.length <= MAX_FAVORITES) return candidates;
  const picked = new Set(current);
  const room = MAX_FAVORITES - candidates.filter((c) => picked.has(c.ref)).length;
  let others = 0;
  return candidates.filter((c) => picked.has(c.ref) || others++ < room);
}

/** The character's favorites that still exist (a custom move may have been deleted), in their usual order. */
export function resolveFavorites(candidates: MoveChoice[], favorites: string[] | undefined): MoveChoice[] {
  const picked = new Set(favorites ?? []);
  return candidates.filter((c) => picked.has(c.ref));
}
