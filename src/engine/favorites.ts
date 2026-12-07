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

/** A menu in the edit form: up to 25 of one kind of move. */
export interface FavoriteMenu {
  id: string;
  kind: MoveChoice['kind'];
  options: MoveChoice[];
  /** How many of this kind there are in all (more than the menus show, for a big campaign). */
  total: number;
}

/** Custom moves get two menus (a campaign may have up to 100); the game's moves get one. */
const CUSTOM_MENUS = ['fav_custom', 'fav_custom2'];

/**
 * The edit form's menus: custom moves (most playbook moves) in up to two, then the game's own,
 * so custom moves aren't crowded out by the game's. When there are more custom moves than fit,
 * the current picks come first, then the ones this player made, then everyone else's.
 */
export function favoriteMenus(candidates: MoveChoice[], current: string[], player: string): FavoriteMenu[] {
  const picked = new Set(current);
  const rank = (c: MoveChoice) => (picked.has(c.ref) ? 0 : c.kind === 'custom' && c.move.created_by === player ? 1 : 2);
  const customs = candidates.filter((c) => c.kind === 'custom');
  const room = CUSTOM_MENUS.length * MAX_FAVORITES;
  // Choose which fit by rank, then keep them in their usual (alphabetical) order.
  const fit = new Set([...customs].sort((x, y) => rank(x) - rank(y)).slice(0, room));
  const shown = customs.filter((c) => fit.has(c));
  const menus: FavoriteMenu[] = CUSTOM_MENUS.map((id, i) => ({
    id,
    kind: 'custom' as const,
    options: shown.slice(i * MAX_FAVORITES, (i + 1) * MAX_FAVORITES),
    total: customs.length,
  }));
  const game = candidates.filter((c) => c.kind === 'game');
  menus.push({ id: 'fav_game', kind: 'game', options: favoriteOptions(game, current), total: game.length });
  return menus.filter((m) => m.options.length);
}

/**
 * The favorites a form submission asks for. `chosen` is each menu's choices (a menu missing from the
 * submission counts as none chosen); picks no menu could show are kept.
 */
export function submittedFavorites(
  candidates: MoveChoice[],
  current: string[],
  player: string,
  chosen: Map<string, string[]>,
): string[] {
  const menus = favoriteMenus(candidates, current, player);
  const shown = new Set(menus.flatMap((m) => m.options.map((o) => o.ref)));
  const refs = [...current.filter((f) => !shown.has(f)), ...menus.flatMap((m) => chosen.get(m.id) ?? [])];
  return resolveFavorites(candidates, refs).map((c) => c.ref);
}

/** The character's favorites that still exist (a custom move may have been deleted), in their usual order. */
export function resolveFavorites(candidates: MoveChoice[], favorites: string[] | undefined): MoveChoice[] {
  const picked = new Set(favorites ?? []);
  return candidates.filter((c) => picked.has(c.ref));
}
