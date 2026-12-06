import type { Game, Generator, GeneratorSet, Move, Relation, Stat } from '../../schema/game.schema.js';
import { games, generatorSets } from '../generated/games.js';

export type { Game, Generator, GeneratorSet, Move, Relation, Stat };

const byId = new Map(games.map((g) => [g.id, g]));

export const allGames: readonly Game[] = games;

export function getGame(id: string): Game | undefined {
  return byId.get(id);
}

export function findMove(game: Game, id: string): Move | undefined {
  return game.moves.find((m) => m.id === id);
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Moves ranked for autocomplete: exact id/alias, then name prefix, then word prefix, then
 * substring of name or alias. An empty query lists moves in file order.
 */
export function searchMoves(game: Game, query: string, limit = 25): Move[] {
  const q = normalize(query);
  if (!q) return game.moves.slice(0, limit);
  const score = (m: Move): number => {
    const names = [m.id, ...m.aliases].map(normalize);
    if (names.includes(q)) return 0;
    if (normalize(m.name).startsWith(q)) return 1;
    if (
      m.name
        .toLowerCase()
        .split(/\W+/)
        .some((w) => w.startsWith(q))
    )
      return 2;
    if (normalize(m.name).includes(q) || names.some((n) => n.includes(q))) return 3;
    return Infinity;
  };
  return game.moves
    .map((m, i) => ({ m, s: score(m), i }))
    .filter((x) => x.s !== Infinity)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.m);
}

/** Finds a character stat by id, label or alias, ignoring case and spaces ("lvl", "Level"). */
export function findStat(game: Game, token: string): Stat | undefined {
  return matchStat(game.stats, token);
}

/** Finds a campaign-wide stat (e.g. Masks Team) the same way. */
export function findCampaignStat(game: Game, token: string): Stat | undefined {
  return matchStat(game.campaign_stats, token);
}

export function matchStat(stats: readonly Stat[], token: string): Stat | undefined {
  const t = normalize(token);
  return (
    stats.find((s) => normalize(s.id) === t || normalize(s.label) === t) ??
    stats.find((s) => s.aliases.some((a) => normalize(a) === t))
  );
}

export function findRelation(game: Game, id: string): Relation | undefined {
  return game.relations.find((r) => r.id === id);
}

/** Every relation id across all games, first definition wins (the build checks they agree). */
export function allRelations(): Relation[] {
  const seen = new Map<string, Relation>();
  for (const g of games) for (const r of g.relations) if (!seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()];
}

export function generatorsFor(game: Game): GeneratorSet | undefined {
  return game.generators ? generatorSets.find((s) => s.id === game.generators) : undefined;
}

/** The stats a "choose" move lets the player pick from. */
export function choosableStats(game: Game, move: Move): Stat[] {
  const roll = move.roll;
  if (roll === 'choose') return game.stats.filter((s) => s.type === 'modifier');
  if (roll && typeof roll === 'object' && 'choose' in roll) {
    return game.stats.filter((s) => s.type === 'modifier' && s.group === roll.choose);
  }
  return [];
}
