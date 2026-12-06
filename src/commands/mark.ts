/**
 * /mark and /clear: tick boxes on the sheet.
 *   - checks stats: mark/clear a condition or faction mark (fixed choices) or a free-text entry
 *   - numeric stats (tracks, counters, clocks): /mark adds 1 (mark XP, mark corruption);
 *     /clear resets to the minimum (clear your corruption track)
 *   - campaign stats (Masks Team) work the same way
 * Autocomplete values are "<scope>:<stat>[:<entry>]" with scope c (character) or t (table).
 */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  type APIApplicationCommandOptionChoice,
} from 'discord-api-types/v10';
import { getCampaignState, updateCampaignState } from '../db/campaigns.js';
import { getCharacter, updateCharacter } from '../db/characters.js';
import { parseOptions, userId } from '../discord/options.js';
import { reply } from '../discord/util.js';
import {
  campaignScope,
  checkLabel,
  clearCheck,
  describeChange,
  markCheck,
  numericValue,
  shiftOne,
  statValue,
  type Scope,
  type StatValues,
} from '../engine/sheet.js';
import { UserError } from '../errors.js';
import { matchStat, type Game, type Stat } from '../games/index.js';
import { findTable, requireTable, type Table } from './context.js';
import type { Command, CommandContext } from './types.js';

type Which = 'mark' | 'clear';

interface Target {
  scope: 'c' | 't';
  stat: Stat;
  entry?: string;
}

function makeCommand(which: Which): Command {
  return {
    definition: {
      name: which,
      description:
        which === 'mark'
          ? 'Mark a condition or box, or add 1 to a track (e.g. XP)'
          : 'Clear a condition or box, or reset a track',
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'what',
          description: 'Start typing, e.g. afraid, xp, corruption',
          required: true,
          autocomplete: true,
          max_length: 120,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    async execute(ctx) {
      const table = await requireTable(ctx.interaction, ctx.env);
      const target = resolve(table.game, parseOptions(ctx.interaction.data.options).string('what') ?? '');
      return target.scope === 't' ? onCampaign(ctx, table, target, which) : onCharacter(ctx, table, target, which);
    },

    async autocomplete({ interaction, env }) {
      const table = await findTable(interaction, env);
      if (!table) return [];
      const typed = (parseOptions(interaction.data.options).string('what') ?? '').trim();
      const character = await getCharacter(env.DB, table.campaign.id, userId(interaction));
      const campaign = await getCampaignState(env.DB, table.campaign.id);
      return suggestions(table.game, which, typed, character?.stats ?? {}, campaign.stats);
    },
  };
}

export const markCommand = makeCommand('mark');
export const clearCommand = makeCommand('clear');

async function onCharacter({ interaction, env }: CommandContext, table: Table, target: Target, which: Which) {
  const { game } = table;
  const updated = await updateCharacter(env.DB, table.campaign.id, userId(interaction), (c) => {
    const { values, line } = apply(game, c.stats, target, which);
    return { stats: values, result: line };
  });
  if (!updated)
    throw new UserError(
      `You don't have a ${game.name} character in this channel yet. Create one with \`/character new\`.`,
    );
  const line =
    updated.result ??
    describeChange(
      game,
      change(game, target, updated.before.stats, updated.after.stats),
      updated.before.stats,
      updated.after.stats,
    );
  return reply({ author: { name: updated.after.name }, description: line, footer: { text: game.name } });
}

async function onCampaign({ env }: CommandContext, table: Table, target: Target, which: Which) {
  const scope = campaignScope(table.game);
  const updated = await updateCampaignState(env.DB, table.campaign.id, (s) => {
    const { values, line } = apply(scope, s.stats, target, which);
    return { state: { ...s, stats: values }, result: line };
  });
  const line =
    updated.result ??
    describeChange(
      scope,
      change(scope, target, updated.before.stats, updated.after.stats),
      updated.before.stats,
      updated.after.stats,
    );
  return reply({ description: line, footer: { text: `${table.game.name} · shared by the table` } });
}

/** Applies the mark/clear. Returns a message for checks; numeric changes are described by the caller. */
function apply(scope: Scope, current: StatValues, target: Target, which: Which): { values: StatValues; line?: string } {
  const { stat } = target;
  if (stat.type === 'checks') {
    if (which === 'mark') {
      if (!target.entry) throw new UserError(`Say which ${stat.label.toLowerCase()} to mark.`);
      const r = markCheck(scope, current, stat, target.entry);
      return { values: r.values, line: `**${stat.label}:** ${r.message}` };
    }
    const r = clearCheck(scope, current, stat, target.entry ?? 'all');
    return { values: r.values, line: `**${stat.label}:** ${r.message}` };
  }
  if (stat.type === 'die') throw new UserError(`${stat.label} is a die; change it with \`/stat set\`.`);
  const values = { ...current };
  if (which === 'mark') {
    shiftOne(scope, values, stat, 1);
  } else {
    const floor = stat.type === 'track' ? stat.min : stat.type === 'clock' ? 0 : (stat.min ?? 0);
    values[stat.id] = floor;
  }
  return { values };
}

function change(scope: Scope, target: Target, before: StatValues, after: StatValues) {
  return {
    stat: target.stat,
    from: statValue(scope, before, target.stat.id),
    to: statValue(scope, after, target.stat.id)!,
  };
}

/** Turns an autocomplete value or typed text into a target. */
function resolve(game: Game, raw: string): Target {
  const m = /^([ct]):([a-z0-9_]+)(?::(.*))?$/.exec(raw);
  if (m) {
    const stats = m[1] === 't' ? game.campaign_stats : game.stats;
    const stat = stats.find((s) => s.id === m[2]);
    if (stat) return { scope: m[1] as 'c' | 't', stat, ...(m[3] ? { entry: m[3] } : {}) };
  }
  // Typed text: a choice ("afraid", "night"), a markable stat ("xp", "corruption"), or free text
  // for a free checks stat. Choices come first: Urban Shadows has both a Night stat and a Night
  // faction mark, and /mark means the mark. Modifier stats and dice are never marked.
  const text = raw.trim();
  for (const s of game.stats) {
    if (
      s.type === 'checks' &&
      s.choices?.some((c) => c.id === text.toLowerCase() || c.label.toLowerCase() === text.toLowerCase())
    ) {
      return { scope: 'c', stat: s, entry: text };
    }
  }
  const markable = (s: Stat) => s.type !== 'modifier' && s.type !== 'die';
  const stat = matchStat(game.stats.filter(markable), text);
  if (stat) return { scope: 'c', stat };
  const tableStat = matchStat(game.campaign_stats.filter(markable), text);
  if (tableStat) return { scope: 't', stat: tableStat };
  const free = game.stats.find((s) => s.type === 'checks' && !s.choices);
  if (free && text) return { scope: 'c', stat: free, entry: text };
  throw new UserError(`I don't know what \`${text}\` is in ${game.name}. Pick from the suggestions.`);
}

function suggestions(
  game: Game,
  which: Which,
  typed: string,
  mine: StatValues,
  shared: StatValues,
): APIApplicationCommandOptionChoice[] {
  const out: APIApplicationCommandOptionChoice[] = [];
  const add = (name: string, value: string) => out.push({ name: name.slice(0, 100), value: value.slice(0, 100) });
  const t = typed.toLowerCase();
  const matches = (...words: string[]) => !t || words.some((w) => w.toLowerCase().includes(t));

  for (const stat of game.stats) {
    if (stat.type === 'checks') {
      const marked = (statValue(game, mine, stat.id) as string[]) ?? [];
      if (stat.choices) {
        for (const c of stat.choices) {
          const isMarked = marked.includes(c.id);
          if (which === 'mark' ? !isMarked : isMarked) {
            if (matches(c.label, stat.label)) add(`${c.label} (${stat.label})`, `c:${stat.id}:${c.id}`);
          }
        }
      } else if (which === 'mark' && typed) {
        add(`${stat.label}: ${typed}`, `c:${stat.id}:${typed}`);
      } else if (which === 'clear') {
        for (const e of marked)
          if (matches(e, stat.label)) add(`${checkLabel(stat, e)} (${stat.label})`, `c:${stat.id}:${e}`);
      }
      if (which === 'clear' && marked.length && matches(stat.label, 'all')) add(`All ${stat.label}`, `c:${stat.id}`);
    } else if (stat.type !== 'die' && stat.type !== 'modifier' && matches(stat.label, stat.id, ...stat.aliases)) {
      add(which === 'mark' ? `${stat.label} +1` : `Reset ${stat.label}`, `c:${stat.id}`);
    }
  }
  const scope = campaignScope(game);
  for (const stat of game.campaign_stats) {
    if (stat.type === 'die' || stat.type === 'checks' || stat.type === 'modifier') continue;
    if (matches(stat.label, stat.id)) {
      const now = numericValue(scope, shared, stat.id) ?? 0;
      add(`${which === 'mark' ? `${stat.label} +1` : `Reset ${stat.label}`} (table, now ${now})`, `t:${stat.id}`);
    }
  }
  return out.slice(0, 25);
}
