import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  ComponentType,
  InteractionContextType,
  InteractionResponseType,
  MessageFlags,
  type APIInteraction,
  type APIInteractionResponse,
} from 'discord-api-types/v10';
import { getCustomMove, listCustomMoves } from '../db/customMoves.js';
import { buttonRow, CUSTOM_ID_MAX, customId } from '../discord/components.js';
import { parseOptions } from '../discord/options.js';
import { reply } from '../discord/util.js';
import { cryptoRng, describeRoll, formatExpression, type Rng } from '../engine/dice.js';
import {
  NoCharacterError,
  resolveCustomMove,
  resolveMove,
  type Band,
  type CustomMove,
  type MoveInput,
  type MoveResult,
} from '../engine/moves.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { choosableStats, findMove, searchMoves, type Game, type Move } from '../games/index.js';
import { slugify } from './customMove.js';
import { findTable, myCharacter, requireMyCharacter, requireTable, speaker, type Table } from './context.js';
import { onMissActive } from './game.js';
import { rollableEntries } from './relations.js';
import { getCampaignState } from '../db/campaigns.js';
import { updateCharacter, type Character } from '../db/characters.js';
import { findEntry } from '../engine/relations.js';
import { applySpikes } from '../engine/spikes.js';
import { describeChange, shiftOne } from '../engine/sheet.js';
import type { Command } from './types.js';

export const BAND_LABELS: Record<Band, string> = {
  critical: '12+ · Great success',
  hit: '10+ · Success',
  partial: '7–9 · Mixed success',
  miss: '6− · Miss',
};

/** Autocomplete values for custom moves carry this prefix; game move values are plain ids. */
export const CUSTOM = 'custom:';

export interface MoveRequest {
  /** A game move id, "custom:<slug>", or whatever the player typed. */
  ref: string;
  stat?: string;
  bonus?: string;
  /** Name of someone to add a rollable relation with (Hx, Strings...). */
  with?: string;
}

type Found = { kind: 'game'; move: Move } | { kind: 'custom'; move: CustomMove };

export function makeMoveCommand(rng: Rng = cryptoRng): Command {
  return {
    definition: {
      name: 'move',
      description: "Look up or roll one of your game's moves, or a custom move",
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'name',
          description: 'Start typing a move name',
          required: true,
          autocomplete: true,
          max_length: 100,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'bonus',
          description: 'Extra to add, e.g. +1, -1, +1d4 (default: none)',
          max_length: 50,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'stat',
          description: "For moves where you choose the stat (if it's needed and missing, you'll be asked)",
          autocomplete: true,
          max_length: 30,
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'with',
          description: 'Add your Hx, Strings, Links or Giri with someone (default: no one)',
          autocomplete: true,
          max_length: 60,
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    async execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const req: MoveRequest = {
        ref: opts.string('name') ?? '',
        stat: opts.string('stat'),
        bonus: opts.string('bonus'),
        with: opts.string('with'),
      };
      return (await statPicker(interaction, env, req)) ?? runMove(interaction, env, rng, req);
    },

    /**
     * "Roll again": the clicker rolls the same move with the same stat and bonus.
     * "pick": the stat chosen in the private menu for a choose-a-stat move; the menu is replaced by
     * a note and the roll is posted for the table.
     */
    async button({ interaction, env, action, payload, effects }) {
      const [ref = '', stat = '', bonus = '', withName = ''] = payload.split('|').map(unescapeField);
      const picked = action === 'pick' && 'values' in interaction.data ? interaction.data.values[0] : undefined;
      // The menu only rolls: if the character has gone since it was shown, say so rather than post text.
      if (action === 'pick') await requireMyCharacter(interaction, env, await requireTable(interaction, env));
      const res = await runMove(interaction, env, rng, {
        ref,
        stat: picked ?? (stat || undefined),
        bonus: bonus || undefined,
        with: withName || undefined,
      });
      if (action !== 'pick' || res.type !== InteractionResponseType.ChannelMessageWithSource || !res.data) return res;
      effects.followUp(res.data);
      const label = (await requireTable(interaction, env)).game.stats.find((s) => s.id === picked)?.label ?? picked;
      return {
        type: InteractionResponseType.UpdateMessage,
        data: { content: `Rolled with +${label}.`, components: [] },
      };
    },

    async autocomplete({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await findTable(interaction, env);
      if (!table) return [];
      const typed = opts.string(opts.focused ?? '') ?? '';
      if (opts.focused === 'stat') {
        const found = await findAny(env, table, opts.string('name') ?? '');
        return statChoices(table.game, found?.kind === 'game' ? found.move : undefined, typed);
      }
      if (opts.focused === 'with') {
        const mine = await myCharacter(interaction, env, table);
        return rollableEntries(table.game, mine?.features.relations)
          .filter(({ entry }) => entry.name.toLowerCase().includes(typed.toLowerCase()))
          .slice(0, 25)
          .map(({ relation, entry }) => ({
            name: `${entry.name} (${relation.label} ${entry.value})`,
            value: entry.name,
          }));
      }
      const t = typed.toLowerCase();
      const customs = (await listCustomMoves(env.DB, table.campaign.id))
        .filter((m) => m.name.toLowerCase().includes(t))
        .map((m) => ({ name: `${m.name} · Custom`.slice(0, 100), value: `${CUSTOM}${m.slug}` }));
      const moves = searchMoves(table.game, typed).map((m) => ({ name: moveLabel(table.game, m), value: m.id }));
      // The player's favorite moves come first (marked ★).
      const favorites = new Set((await myCharacter(interaction, env, table))?.features.favorites ?? []);
      const isFavorite = (c: { value: string }) => favorites.has(c.value);
      const first = [...moves, ...customs].filter(isFavorite).map((c) => ({ ...c, name: `★ ${c.name}`.slice(0, 100) }));
      const rest = { customs: customs.filter((c) => !isFavorite(c)), moves: moves.filter((c) => !isFavorite(c)) };
      // Leave room for game moves: a campaign may have dozens of custom moves.
      return [
        ...first,
        ...rest.customs.slice(0, Math.max(10, 25 - first.length - rest.moves.length)),
        ...rest.moves,
      ].slice(0, 25);
    },
  };
}

export async function runMove(interaction: APIInteraction, env: AppEnv, rng: Rng, req: MoveRequest) {
  const table = await requireTable(interaction, env);
  const { game } = table;
  const found = await findAny(env, table, req.ref);
  if (!found)
    throw new UserError(`${game.name} has no move matching \`${req.ref}\`, and there's no custom move by that name.`);

  const character = await myCharacter(interaction, env, table);
  let result: MoveResult;
  let hint: string | undefined;
  try {
    const input: MoveInput = {
      stats: character?.stats,
      chosenStat: req.stat,
      bonus: req.bonus,
      extras: req.with
        ? [withBonus(game, character, req.with, found.kind === 'game' ? found.move.with : undefined)]
        : [],
      features: character?.features,
    };
    result =
      found.kind === 'game'
        ? resolveMove(game, found.move, input, rng)
        : resolveCustomMove(game, found.move, input, rng);
  } catch (e) {
    if (!(e instanceof NoCharacterError)) throw e;
    result = { kind: 'text' };
    hint = 'To roll this move, create a character with `/character new`.';
  }

  const move = found.move;
  const parts = [move.text];
  if (hint) parts.push('', `*${hint}*`);
  if (result.kind !== 'text') parts.push('', `🎲 ${describeRoll(result.roll)} = **${result.roll.total}**`);
  if (result.kind === 'banded') {
    parts.push(`**${BAND_LABELS[result.band].replace('12+', `${game.critical_at}+`)}**`);
    if (result.outcome) parts.push(result.outcome);
    if (result.advancedNote) {
      parts.push('', `**${game.critical_at}+, if you've advanced this move:** ${result.advancedNote}`);
    }
  }
  if (result.kind !== 'text' && character) {
    const effects = await saveEffects(env, table, character.user_id, result);
    if (effects.length) parts.push('', ...effects.map((e) => `*${e}*`));
  }

  const ref = found.kind === 'game' ? found.move.id : `${CUSTOM}${found.move.slug}`;
  const button =
    result.kind === 'text'
      ? undefined
      : buttonRow(
          'Roll again',
          customId('move', 'roll', [ref, req.stat ?? '', req.bonus ?? '', req.with ?? ''].map(escapeField).join('|')),
        );
  return reply(
    {
      author: { name: speaker(interaction, character) },
      title: result.kind === 'dice' ? `${move.name} (${formatExpression(result.expression)})` : move.name,
      description: parts.join('\n'),
      ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
      footer: { text: found.kind === 'custom' ? `${game.name} · Custom move` : game.name },
    },
    button ? { components: [button] } : {},
  );
}

/**
 * A choose-a-stat move asked for without `stat`: instead of an error, a private menu of the stats
 * it allows. Undefined when no menu is needed (stat given, other moves, no character to roll with).
 */
async function statPicker(interaction: APIInteraction, env: AppEnv, req: MoveRequest) {
  if (req.stat) return undefined;
  const table = await requireTable(interaction, env);
  const found = await findAny(env, table, req.ref);
  if (found?.kind !== 'game') return undefined;
  const stats = choosableStats(table.game, found.move);
  if (!stats.length || !(await myCharacter(interaction, env, table))) return undefined;
  const id = customId('move', 'pick', [found.move.id, '', req.bonus ?? '', req.with ?? ''].map(escapeField).join('|'));
  if (id.length > CUSTOM_ID_MAX) return undefined; // the roll's error lists the stats instead
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: {
      content: `**${found.move.name}**: which stat do you roll with?`,
      flags: MessageFlags.Ephemeral,
      components: [
        {
          type: ComponentType.ActionRow,
          components: [
            {
              type: ComponentType.StringSelect,
              custom_id: id,
              placeholder: 'Roll with…',
              options: stats.slice(0, 25).map((s) => ({ label: `+${s.label}`, value: s.id })),
            },
          ],
        },
      ],
    },
  } satisfies APIInteractionResponse;
}

/** Button payload fields are joined with "|", which names may contain. */
const escapeField = (s: string) => s.replace(/%/g, '%25').replace(/\|/g, '%7C');
const unescapeField = (s: string) => s.replace(/%7C/g, '|').replace(/%25/g, '%');

/**
 * The value of a rollable relation (Hx, Strings, Links, Giri) with someone, as a roll term. A move
 * with `with:` in the YAML looks in that relation first.
 */
function withBonus(game: Game, character: Character | null, name: string, prefer?: string) {
  if (!character)
    throw new NoCharacterError('You need a character to roll with someone. Create one with `/character new`.');
  const rollable = game.relations
    .filter((r) => r.rollable)
    .sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer));
  if (!rollable.length) throw new UserError(`${game.name} has nothing to roll with someone.`);
  for (const r of rollable) {
    for (const side of Object.keys(character.features.relations?.[r.id] ?? {})) {
      const entry = findEntry(character.features.relations?.[r.id], side, name);
      if (entry) return { label: `${r.label} with ${entry.name}`, value: entry.value };
    }
  }
  return { label: `${rollable[0]!.label} with ${name.trim()} (none recorded)`, value: 0 };
}

/**
 * Saves what a roll changed: spikes (The Veil) and marking a track on a miss (e.g. Masks
 * Potential, when the table has that rule on). Returns lines to show.
 */
async function saveEffects(env: AppEnv, table: Table, user: string, result: Exclude<MoveResult, { kind: 'text' }>) {
  const { game } = table;
  const notes = [...result.notes];
  const missMark =
    result.kind === 'banded' &&
    result.band === 'miss' &&
    game.on_miss &&
    onMissActive(game, (await getCampaignState(env.DB, table.campaign.id)).options)
      ? game.stats.find((s) => s.id === game.on_miss!.mark)
      : undefined;
  if (!result.spikes && !missMark) return notes;
  const updated = await updateCharacter(env.DB, table.campaign.id, user, (c) => {
    const stats = { ...c.stats };
    const change = missMark ? shiftOne(game, stats, missMark, 1) : undefined;
    // Re-apply spikes to the stored state (not the one read before rolling) so concurrent rolls add up.
    const spikes = result.spikeTerms ? applySpikes(game, result.spikeTerms, c.features.spikes)?.state : undefined;
    return { stats, features: spikes ? { ...c.features, spikes } : c.features, result: change };
  });
  if (updated?.result) {
    notes.push(
      `Missed: marked ${describeChange(game, updated.result, updated.before.stats, updated.after.stats).replace(/\*\*/g, '')}`,
    );
  }
  return notes;
}

/** Resolves a move reference: autocomplete value, game move id, custom move name, or search. */
async function findAny(env: AppEnv, table: Table, ref: string): Promise<Found | null> {
  const { game, campaign } = table;
  if (ref.startsWith(CUSTOM)) {
    const custom = await getCustomMove(env.DB, campaign.id, ref.slice(CUSTOM.length));
    return custom ? { kind: 'custom', move: custom } : null;
  }
  const exact = findMove(game, ref);
  if (exact) return { kind: 'game', move: exact };
  const custom = slugify(ref) ? await getCustomMove(env.DB, campaign.id, slugify(ref)) : null;
  if (custom) return { kind: 'custom', move: custom };
  const searched = searchMoves(game, ref, 1)[0];
  return searched ? { kind: 'game', move: searched } : null;
}

function moveLabel(game: Game, move: Move): string {
  const category = game.categories.find((c) => c.id === move.category)?.name;
  return (category ? `${move.name} · ${category}` : move.name).slice(0, 100);
}

function statChoices(game: Game, move: Move | undefined, typed: string) {
  const choosable = move ? choosableStats(game, move) : [];
  const candidates = choosable.length ? choosable : game.stats.filter((s) => s.type === 'modifier');
  const t = typed.toLowerCase();
  return candidates
    .filter((s) => s.id.startsWith(t) || s.label.toLowerCase().startsWith(t))
    .slice(0, 25)
    .map((s) => ({ name: s.label, value: s.id }));
}
