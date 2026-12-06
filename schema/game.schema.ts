/**
 * Schema for games/*.yaml. scripts/build-games.ts validates every game file against this and
 * compiles the result into src/generated/games.ts. Runtime code imports only the types below.
 */
import { z } from 'zod';

const statId = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'use lowercase letters, digits and _ (like "str" or "hard")')
  .refine((s) => !RESERVED_STAT_IDS.includes(s), 'this word is reserved; pick another stat id');
const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use lowercase words joined by hyphens (like "hack-and-slash")');
const text = z.string().trim().min(1, 'must not be empty');
const int = z.number().int('must be a whole number');

/** Words with a special meaning in `roll:` that can't also be stat ids. */
export const RESERVED_STAT_IDS = ['plain', 'choose', 'name'];

const numeric = { id: statId, label: text, default: int.default(0), min: int.optional(), max: int.optional() };

const StatSchema = z.discriminatedUnion('type', [
  /** Rolled stat such as STR or Cool. `group` lets moves say "roll with one of these". */
  z.strictObject({ ...numeric, type: z.literal('modifier'), group: statId.optional() }),
  /** Plain number such as HP, Cred or Level. */
  z.strictObject({ ...numeric, type: z.literal('counter') }),
  /** "3 / 8"-style track. max is a number or another stat plus a constant. */
  z.strictObject({
    id: statId,
    label: text,
    type: z.literal('track'),
    default: int.default(0),
    min: int.default(0),
    max: z.union([int.positive(), z.strictObject({ stat: statId, plus: int })]),
    /** Shown next to the track when it's full, e.g. "Level up!" */
    full_note: text.optional(),
    /** Allow values above max (e.g. Dungeon World XP keeps counting past a level-up). Default: capped at max. */
    can_exceed: z.boolean().default(false),
  }),
  /** A die size such as a damage die. */
  z.strictObject({
    id: statId,
    label: text,
    type: z.literal('die'),
    choices: z.array(z.string().regex(/^d\d+$/, 'write dice like "d8"')).min(1),
    default: z.string().optional(),
  }),
]);

/**
 * How a move rolls:
 *   str              2d6 + that stat
 *   choose           2d6 + a stat the player picks (any modifier stat)
 *   { choose: grp }  2d6 + a stat the player picks from a modifier group
 *   plain            2d6 + an optional number
 *   { dice: expr }   a dice expression such as "dam" or "1d6"; no outcome bands
 */
const RollSchema = z.union([
  z.literal('plain'),
  z.literal('choose'),
  statId,
  z.strictObject({ choose: statId }),
  z.strictObject({ dice: text }),
]);

const OutcomesSchema = z.strictObject({
  /** 12+. See the game-level `critical` setting for when it applies. */
  critical: text.optional(),
  hit: text,
  partial: text,
  miss: text,
});

const MoveSchema = z.strictObject({
  id: slug,
  name: text,
  /** Extra words players might search for, e.g. v1's command names. */
  aliases: z.array(z.string().trim().toLowerCase()).default([]),
  category: slug,
  text,
  roll: RollSchema.optional(),
  outcomes: OutcomesSchema.optional(),
});

export const GameSchema = z
  .strictObject({
    id: slug,
    name: text,
    icon: z.url().optional(),
    /** Authors and license of the game text, shown by /game info. Required where the license asks for attribution. */
    credits: text.optional(),
    /** always: 12+ replaces the 10+ result. advanced: 12+ text is shown as a note for advanced moves. */
    critical: z.enum(['always', 'advanced']).default('advanced'),
    features: z.array(statId).default([]),
    stats: z.array(StatSchema).min(1),
    categories: z.array(z.strictObject({ id: slug, name: text })).min(1),
    moves: z.array(MoveSchema).min(1),
  })
  .superRefine((game, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });

    const stats = new Map(game.stats.map((s) => [s.id, s]));
    duplicates(game.stats.map((s) => s.id)).forEach((id) => issue(['stats'], `stat id "${id}" is used twice`));
    duplicates(game.moves.map((m) => m.id)).forEach((id) => issue(['moves'], `move id "${id}" is used twice`));
    duplicates(game.categories.map((c) => c.id)).forEach((id) =>
      issue(['categories'], `category id "${id}" is used twice`),
    );
    const isNumeric = (id: string) => ['modifier', 'counter', 'track'].includes(stats.get(id)?.type ?? '');
    const groups = new Set(game.stats.flatMap((s) => (s.type === 'modifier' && s.group ? [s.group] : [])));
    const categories = new Set(game.categories.map((c) => c.id));

    game.stats.forEach((s, i) => {
      if (s.type === 'track' && typeof s.max === 'object' && !isNumeric(s.max.stat)) {
        issue(['stats', i, 'max', 'stat'], `"${s.max.stat}" is not a numeric stat in this game`);
      }
      if (s.type === 'die' && s.default !== undefined && !s.choices.includes(s.default)) {
        issue(['stats', i, 'default'], `"${s.default}" is not one of the choices`);
      }
    });

    game.moves.forEach((m, i) => {
      if (!categories.has(m.category)) issue(['moves', i, 'category'], `no category with id "${m.category}"`);
      const r = m.roll;
      const banded = r !== undefined && !(typeof r === 'object' && 'dice' in r);
      if (typeof r === 'string' && r !== 'plain' && r !== 'choose' && !isNumeric(r)) {
        issue(['moves', i, 'roll'], `"${r}" is not a numeric stat in this game`);
      }
      if (typeof r === 'object' && 'choose' in r && !groups.has(r.choose)) {
        issue(['moves', i, 'roll', 'choose'], `no modifier stats have group "${r.choose}"`);
      }
      if (banded && !m.outcomes) issue(['moves', i], 'a move that rolls 2d6 needs outcomes (hit, partial, miss)');
      if (!banded && m.outcomes) issue(['moves', i, 'outcomes'], 'outcomes only apply to moves that roll 2d6');
    });
  });

function duplicates(ids: string[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

export type Game = z.output<typeof GameSchema>;
export type Stat = Game['stats'][number];
export type Move = Game['moves'][number];
export type MoveRoll = NonNullable<Move['roll']>;
