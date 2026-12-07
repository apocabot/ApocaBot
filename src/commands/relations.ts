/**
 * One slash command per relation id found in the games' YAML: /hx, /strings, /links, /giri,
 * /debts, /influence. Verbs follow the relation's kind:
 *   number: list, add, subtract, set, remove
 *   count:  list, gain, spend, remove
 *   flag:   list, add, remove
 * The command replies with a clear error in channels whose game doesn't use that relation.
 */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  type APIApplicationCommandBasicOption,
  type APIApplicationCommandSubcommandOption,
} from 'discord-api-types/v10';
import { listCharacters, updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { reply } from '../discord/util.js';
import {
  adjust,
  entries,
  formatEntry,
  NO_SIDE,
  removeEntry,
  setValue,
  sideLabel,
  sideOf,
  type Adjustment,
  type RelationState,
} from '../engine/relations.js';
import { describeChange, shiftOne, type Change } from '../engine/sheet.js';
import { UserError } from '../errors.js';
import { allRelations, findRelation, type Game, type Relation } from '../games/index.js';
import { findTable, requireMyCharacter, requireTable } from './context.js';
import type { Command } from './types.js';

const VERBS = {
  number: { up: 'add', down: 'subtract' },
  count: { up: 'gain', down: 'spend' },
  flag: { up: 'add', down: 'remove' },
} as const;

export function makeRelationCommand(rel: Relation): Command {
  const verbs = VERBS[rel.kind];
  const name = (description: string): APIApplicationCommandBasicOption => ({
    type: ApplicationCommandOptionType.String,
    name: 'name',
    description,
    required: true,
    autocomplete: true,
    max_length: 60,
  });
  const side: APIApplicationCommandBasicOption[] = rel.sides
    ? [
        {
          type: ApplicationCommandOptionType.String,
          name: 'side',
          description: 'Which way it goes',
          required: true,
          choices: rel.sides.map((s) => ({ name: s.label, value: s.id })),
        },
      ]
    : [];
  const amount: APIApplicationCommandBasicOption = {
    type: ApplicationCommandOptionType.Integer,
    name: 'amount',
    description: 'How many (default: 1)',
    min_value: 1,
    max_value: 20,
  };
  const sub = (
    n: string,
    description: string,
    options: APIApplicationCommandBasicOption[] = [],
  ): APIApplicationCommandSubcommandOption => ({
    type: ApplicationCommandOptionType.Subcommand,
    name: n,
    description,
    options,
  });
  const lower = rel.label.toLowerCase();

  const subcommands = [
    sub('list', `Show your ${lower}`, [
      {
        type: ApplicationCommandOptionType.Boolean,
        name: 'share',
        description: 'Post it for the whole channel (default: only you see it)',
      },
    ]),
    rel.kind === 'flag'
      ? sub(verbs.up, `Add a name`, [name('Who'), ...side])
      : sub(verbs.up, `${cap(verbs.up)} ${lower} with someone`, [name('Who'), ...side, amount]),
    ...(rel.kind === 'flag'
      ? []
      : [sub(verbs.down, `${cap(verbs.down)} ${lower} with someone`, [name('Who'), ...side, amount])]),
    ...(rel.kind === 'number'
      ? [
          sub('set', `Set your ${lower} with someone`, [
            name('Who'),
            ...side,
            { type: ApplicationCommandOptionType.Integer, name: 'value', description: 'The new value', required: true },
          ]),
        ]
      : []),
    ...(rel.kind === 'flag'
      ? [sub('remove', 'Remove a name', [name('Who'), ...side])]
      : [sub('remove', 'Take a name off the list', [name('Who'), ...side])]),
  ];

  return {
    definition: {
      name: rel.id,
      description: rel.description,
      options: subcommands,
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    async execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await requireTable(interaction, env);
      const relation = requireRelation(table.game, rel.id);
      const character = await requireMyCharacter(interaction, env, table);

      if (opts.subcommand === 'list') {
        const state = character.features.relations?.[relation.id];
        const sides = relation.sides?.map((s) => s.id) ?? [NO_SIDE];
        const sections = sides.map((s) => {
          const list = entries(state, s).map((e) => `• ${formatEntry(relation, e)}`);
          const heading = sideLabel(relation, s);
          return [heading ? `**${heading}**` : '', list.length ? list.join('\n') : '—'].filter(Boolean).join('\n');
        });
        return reply(
          { author: { name: character.name }, title: relation.label, description: sections.join('\n\n') },
          { private: !opts.boolean('share') },
        );
      }

      const who = opts.string('name') ?? '';
      const sideId = sideOf(relation, opts.string('side'));
      const by = opts.integer('amount') ?? 1;
      const verb = opts.subcommand ?? '';

      const updated = await updateCharacter(env.DB, table.campaign.id, userId(interaction), (c) => {
        const current = c.features.relations?.[relation.id];
        let next: RelationState;
        let line: string;
        let mark: Change | undefined;
        const stats = { ...c.stats };
        if (verb === 'remove' && relation.kind !== 'flag') {
          const removed = removeEntry(current, sideId, who);
          next = removed.state;
          line = `Removed ${removed.name} from your ${relation.label}.`;
        } else {
          let adj: Adjustment;
          if (verb === 'set') adj = setValue(relation, current, sideId, who, opts.integer('value') ?? 0);
          else adj = adjust(relation, current, sideId, who, verb === verbs.up ? by : -by);
          next = adj.state;
          line = describeAdjustment(relation, sideId, adj);
          if (adj.wrapped?.mark) {
            const stat = table.game.stats.find((s) => s.id === adj.wrapped!.mark);
            if (stat) mark = shiftOne(table.game, stats, stat, 1);
          }
          if (verb === verbs.down && relation.kind === 'count' && relation.spend_text)
            line += `\n\n${relation.spend_text}`;
        }
        return {
          stats,
          features: { ...c.features, relations: { ...(c.features.relations ?? {}), [relation.id]: next } },
          result: { line, mark },
        };
      });
      if (!updated) throw new UserError('You need a character first.');
      const { line, mark } = updated.result;
      const extra = mark ? `\n${describeChange(table.game, mark, updated.before.stats, updated.after.stats)}` : '';
      return reply({
        author: { name: updated.after.name },
        description: line + extra,
        footer: { text: table.game.name },
      });
    },

    async autocomplete({ interaction, env }) {
      const table = await findTable(interaction, env);
      const relation = table && findRelation(table.game, rel.id);
      if (!table || !relation) return [];
      const typed = (parseOptions(interaction.data.options).string('name') ?? '').toLowerCase();
      const me = userId(interaction);
      const all = await listCharacters(env.DB, table.campaign.id);
      const mine = all.find((c) => c.user_id === me);
      const known = new Set<string>();
      for (const side of Object.values(mine?.features.relations?.[relation.id] ?? {})) {
        for (const e of Object.values(side)) known.add(e.name);
      }
      for (const c of all) if (c.user_id !== me && c.name) known.add(c.name);
      return [...known]
        .filter((n) => n.toLowerCase().includes(typed))
        .slice(0, 25)
        .map((n) => ({ name: n, value: n }));
    },
  };
}

function requireRelation(game: Game, id: string): Relation {
  const relation = findRelation(game, id);
  if (!relation) throw new UserError(`${game.name} doesn't use /${id}.`);
  return relation;
}

function describeAdjustment(rel: Relation, side: string, a: Adjustment): string {
  const where = sideLabel(rel, side);
  const subject = where ? `${where}: ${a.name}` : `${rel.label} with ${a.name}`;
  if (rel.kind === 'flag') return a.after ? `Added. ${subject}.` : `Removed. ${subject} no longer applies.`;
  const fmt = (n: number | undefined) => (n === undefined ? '—' : rel.kind === 'number' && n > 0 ? `+${n}` : String(n));
  const base = `**${subject}:** ${fmt(a.before)} → ${fmt(a.after)}`;
  if (!a.wrapped) return base;
  // The marked stat gets its own describeChange line from the command.
  return `${base}\nIt reached ${fmt(a.wrapped.at)}, so it resets to ${fmt(a.wrapped.to)}.`;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export const relationCommands: Command[] = allRelations().map(makeRelationCommand);

/** Rollable relation entries for /move's `with` option. */
export function rollableEntries(game: Game, state: Record<string, RelationState> | undefined) {
  return game.relations
    .filter((r) => r.rollable)
    .flatMap((r) =>
      Object.values(state?.[r.id] ?? {}).flatMap((side) => Object.values(side).map((e) => ({ relation: r, entry: e }))),
    );
}
