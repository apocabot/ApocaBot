/**
 * Schema for games/*.yaml (and games/generators/*.yaml). scripts/build-games.ts validates every
 * file against this and compiles the result into src/generated/games.ts. Runtime code imports
 * only the types below.
 */
import { z } from 'zod';

/** Words with a special meaning in `roll:` (or used by the bot) that can't also be stat ids. */
export const RESERVED_STAT_IDS = ['plain', 'choose', 'name', 'all'];

const statId = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'use lowercase letters, digits and _ (like "str" or "hard")')
  .refine((s) => !RESERVED_STAT_IDS.includes(s), 'this word is reserved; pick another id');
const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use lowercase words joined by hyphens (like "hack-and-slash")');
const text = z.string().trim().min(1, 'must not be empty');
const int = z.number().int('must be a whole number');

const statBase = {
  id: statId,
  label: text,
  /** Other words players may type for this stat, e.g. v1's short names ("mort" for Mortality). */
  aliases: z.array(z.string().trim().toLowerCase()).default([]),
  /** Example note for the sheet's Change form, e.g. "orc axe" for HP. */
  change_hint: z.string().trim().min(1).max(80).optional(),
};

const numeric = {
  ...statBase,
  default: int.default(0),
  min: int.optional(),
  max: int.optional(),
  /** Shown when /stat shift hits min or max, e.g. Masks: "Instead, mark a condition (GM's choice)." */
  cap_note: text.optional(),
};

/** Text shown from a value upward: { 4: "Unstable!", 7: "Dying!" }. */
const thresholdNotes = z.record(z.string().regex(/^-?\d+$/, 'use whole numbers as keys'), text);

const StatSchema = z.discriminatedUnion('type', [
  /** Rolled stat such as STR or Cool. `group` lets moves say "roll with one of these". */
  z.strictObject({ ...numeric, type: z.literal('modifier'), group: statId.optional() }),
  /** Plain number such as HP, Cred or Level. */
  z.strictObject({ ...numeric, type: z.literal('counter') }),
  /** "3 / 8"-style track. max is a number or another stat plus a constant. */
  z.strictObject({
    ...statBase,
    type: z.literal('track'),
    default: int.default(0),
    min: int.default(0),
    max: z.union([int.positive(), z.strictObject({ stat: statId, plus: int })]),
    /** Shown next to the track when it's full, e.g. "Level up!" */
    full_note: text.optional(),
    /** Shown from a value upward (the highest matching key wins). */
    notes: thresholdNotes.optional(),
    /** Allow values above max (e.g. Dungeon World XP keeps counting past a level-up). Default: capped at max. */
    can_exceed: z.boolean().default(false),
    cap_note: text.optional(),
  }),
  /** A clock such as Apocalypse World harm: values 0..n, each with its own label. */
  z.strictObject({ ...statBase, type: z.literal('clock'), default: int.default(0), labels: z.array(text).min(2) }),
  /** A die size such as a damage die. */
  z.strictObject({
    ...statBase,
    type: z.literal('die'),
    choices: z.array(z.string().regex(/^d\d+$/, 'write dice like "d8"')).min(1),
    default: z.string().optional(),
  }),
  /**
   * Boxes to mark: fixed choices (Masks conditions, Urban Shadows faction marks) or, without
   * choices, free-text entries (Monsterhearts conditions).
   */
  z.strictObject({
    ...statBase,
    type: z.literal('checks'),
    choices: z
      .array(
        z.strictObject({
          id: statId,
          label: text,
          /** While marked, adds `by` to rolls of these moves (Masks: Afraid is -2 to Directly Engage). */
          affects: z.strictObject({ moves: z.array(slug).min(1), by: int }).optional(),
        }),
      )
      .min(1, 'list at least one choice, or leave choices out for free-text entries')
      .max(25, 'Discord menus hold at most 25 choices')
      .optional(),
    /** Shown when every choice is marked. */
    full_note: text.optional(),
  }),
]);

/**
 * How a move rolls:
 *   str              2d6 + that stat
 *   choose           2d6 + a stat the player picks (any modifier stat)
 *   { choose: grp }  2d6 + a stat the player picks from a modifier group
 *   { count: stat }  2d6 + the number of boxes marked on a checks stat
 *   plain            2d6 + an optional bonus only
 *   { dice: expr }   a dice expression such as "dam" or "1d6"; no outcome bands
 */
const RollSchema = z.union([
  z.literal('plain'),
  z.literal('choose'),
  statId,
  z.strictObject({ choose: statId }),
  z.strictObject({ count: statId }),
  z.strictObject({ dice: text }),
]);

const OutcomesSchema = z.strictObject({
  /** The top result (12+ or the game's `critical_at`). See the game-level `critical` setting. */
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
  /**
   * The roll adds your value of this relation with someone the player picks, e.g. `with: hx` for
   * help or interfere (roll+Hx). A rollable number or count relation of this game.
   */
  with: statId.optional(),
  outcomes: OutcomesSchema.optional(),
});

const wrap = z.strictObject({
  /** When the value reaches this... */
  at: int,
  /** ...set it to this instead... */
  to: int,
  /** ...and add 1 to this stat (e.g. exp). */
  mark: statId.optional(),
});

/**
 * Per-character relationships with named others (PCs or NPCs): Hx, Strings, Links, Giri, Debts,
 * Influence. Each relation id becomes a slash command (/hx, /strings, ...).
 */
const RelationSchema = z.strictObject({
  id: statId,
  label: text,
  /** Slash command description, e.g. "Your Hx with other characters". */
  description: text.max(100),
  /**
   * number: a whole number per name (Hx, Links, Giri).
   * count:  0 or more; the entry disappears at 0 (Strings, Debts).
   * flag:   present or not (Influence).
   */
  kind: z.enum(['number', 'count', 'flag']),
  /** Two directions, e.g. Debts "owes you" / "you owe". */
  sides: z.tuple([z.strictObject({ id: statId, label: text }), z.strictObject({ id: statId, label: text })]).optional(),
  min: int.optional(),
  max: int.optional(),
  overflow: wrap.optional(),
  underflow: wrap.optional(),
  /** Can be added to a roll with /move's `with` option (e.g. help/interfere +Hx). */
  rollable: z.boolean().default(false),
  /** Shown after spending (count kind), e.g. Monsterhearts' string options. */
  spend_text: text.optional(),
});

export const GameSchema = z
  .strictObject({
    id: slug,
    name: text,
    icon: z.url().optional(),
    /** Authors and license of the game text, shown by /game info. Required where the license asks for attribution. */
    credits: text.optional(),
    /** The total for the top result. 12 in most games; Uncharted Worlds uses 13. */
    critical_at: int.default(12),
    /** always: the top result replaces the 10+ result. advanced: it's shown as a note for advanced moves. */
    critical: z.enum(['always', 'advanced']).default('advanced'),
    /** Mark a track on a miss, e.g. Masks Potential. optional: tables switch it on with /game option. */
    on_miss: z.strictObject({ mark: statId, label: text, optional: z.boolean().default(true) }).optional(),
    /** Coded mechanics: spikes = The Veil's spiked emotional states. */
    features: z.array(z.enum(['spikes'])).default([]),
    stats: z.array(StatSchema).min(1),
    /** Stats shared by the whole table, e.g. Masks Team or The Veil Prep. */
    campaign_stats: z.array(StatSchema).default([]),
    relations: z.array(RelationSchema).default([]),
    /** Id of a file in games/generators/ whose generators this game offers through /generate. */
    generators: slug.optional(),
    categories: z.array(z.strictObject({ id: slug, name: text })).min(1),
    moves: z.array(MoveSchema).min(1),
  })
  .superRefine((game, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });

    const allStats = [...game.stats, ...game.campaign_stats];
    const stats = new Map(game.stats.map((s) => [s.id, s]));
    duplicates(allStats.map((s) => s.id)).forEach((id) => issue(['stats'], `stat id "${id}" is used twice`));
    duplicates(game.moves.map((m) => m.id)).forEach((id) => issue(['moves'], `move id "${id}" is used twice`));
    duplicates(game.relations.map((r) => r.id)).forEach((id) =>
      issue(['relations'], `relation id "${id}" is used twice`),
    );
    duplicates(game.categories.map((c) => c.id)).forEach((id) =>
      issue(['categories'], `category id "${id}" is used twice`),
    );
    const isNumeric = (id: string) => ['modifier', 'counter', 'track', 'clock'].includes(stats.get(id)?.type ?? '');
    const groups = new Set(game.stats.flatMap((s) => (s.type === 'modifier' && s.group ? [s.group] : [])));
    const categories = new Set(game.categories.map((c) => c.id));
    const moveIds = new Set(game.moves.map((m) => m.id));

    const checkStat = (s: (typeof allStats)[number], path: (string | number)[]) => {
      if (s.type === 'track' && typeof s.max === 'object' && !isNumeric(s.max.stat)) {
        issue([...path, 'max', 'stat'], `"${s.max.stat}" is not a numeric stat in this game`);
      }
      if (s.type === 'die' && s.default !== undefined && !s.choices.includes(s.default)) {
        issue([...path, 'default'], `"${s.default}" is not one of the choices`);
      }
      if (s.type === 'clock' && (s.default < 0 || s.default >= s.labels.length)) {
        issue([...path, 'default'], `must be between 0 and ${s.labels.length - 1}`);
      }
      if (s.type === 'checks') {
        s.choices?.forEach((c, j) =>
          c.affects?.moves.forEach((m) => {
            if (!moveIds.has(m)) issue([...path, 'choices', j, 'affects', 'moves'], `no move with id "${m}"`);
          }),
        );
      }
    };
    game.stats.forEach((s, i) => checkStat(s, ['stats', i]));
    game.campaign_stats.forEach((s, i) => checkStat(s, ['campaign_stats', i]));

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
      if (typeof r === 'object' && 'count' in r && stats.get(r.count)?.type !== 'checks') {
        issue(['moves', i, 'roll', 'count'], `"${r.count}" is not a checks stat in this game`);
      }
      if (m.with) {
        const rel = game.relations.find((x) => x.id === m.with);
        if (!rel) issue(['moves', i, 'with'], `no relation with id "${m.with}"`);
        else if (!rel.rollable) issue(['moves', i, 'with'], `relation "${m.with}" needs rollable: true`);
        if (!banded) issue(['moves', i, 'with'], 'only moves that roll 2d6 can add a relation');
      }
      if (banded && !m.outcomes) issue(['moves', i], 'a move that rolls 2d6 needs outcomes (hit, partial, miss)');
      if (!banded && m.outcomes) issue(['moves', i, 'outcomes'], 'outcomes only apply to moves that roll 2d6');
    });

    game.relations.forEach((r, i) => {
      for (const key of ['overflow', 'underflow'] as const) {
        const mark = r[key]?.mark;
        if (mark && !isNumeric(mark))
          issue(['relations', i, key, 'mark'], `"${mark}" is not a numeric stat in this game`);
      }
      if (r.kind === 'flag' && (r.rollable || r.overflow || r.underflow)) {
        issue(['relations', i], 'flag relations cannot be rollable or wrap');
      }
    });

    if (game.on_miss && !isNumeric(game.on_miss.mark)) {
      issue(['on_miss', 'mark'], `"${game.on_miss.mark}" is not a numeric stat in this game`);
    }
    if (game.features.includes('spikes') && !groups.has('state')) {
      issue(['features'], 'spikes needs modifier stats with group "state"');
    }
  });

/** games/generators/<id>.yaml: random tables and the text templates that draw from them. */
export const GeneratorSetSchema = z
  .strictObject({
    id: slug,
    credits: text.optional(),
    tables: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), z.array(text).min(1)),
    generators: z
      .array(
        z
          .strictObject({
            id: slug,
            name: text,
            /**
             * Output text. {table} draws one entry; {a|b|c} picks one of those tables at random,
             * then draws from it. Use `variants` instead when the player chooses a kind (drone size).
             */
            template: text.optional(),
            variants: z.record(slug, text).optional(),
          })
          .refine((g) => !!g.template !== !!g.variants, 'give either template or variants'),
      )
      .min(1),
  })
  .superRefine((set, ctx) => {
    const tables = new Set(Object.keys(set.tables));
    set.generators.forEach((g, i) => {
      const templates = g.template ? [g.template] : Object.values(g.variants ?? {});
      for (const t of templates) {
        for (const [, ref] of t.matchAll(/\{([^}]+)\}/g)) {
          for (const name of ref!.split('|')) {
            if (!tables.has(name))
              ctx.addIssue({ code: 'custom', path: ['generators', i], message: `no table "${name}"` });
          }
        }
      }
    });
  });

function duplicates(ids: string[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

export type Game = z.output<typeof GameSchema>;
export type Stat = Game['stats'][number];
export type Move = Game['moves'][number];
export type MoveRoll = NonNullable<Move['roll']>;
export type Relation = Game['relations'][number];
export type GeneratorSet = z.output<typeof GeneratorSetSchema>;
export type Generator = GeneratorSet['generators'][number];
