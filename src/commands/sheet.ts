/**
 * The interactive character sheet (/character show): one Components V2 message with the
 * character's stats and controls to roll, adjust tracks, mark conditions and add gear or notes.
 *
 * Built from the game's YAML, so every game gets a sheet without game-specific code:
 *   modifier stats      -> "Roll a stat" select
 *   counters/tracks/clocks (character and shared) -> a "Change" button per stat, which opens a
 *                          form for the amount; the change is posted publicly with an Undo button
 *   die stats           -> a "Roll <die>" button
 *   checks with choices -> a multi-select; free-text checks -> "Add condition" + a clear select
 *   basic moves, custom moves -> one select each; a chosen move opens in the sheet with a Roll
 *                          button (or a stat menu), so choosing a move never rolls it by accident
 *
 * Every click re-reads the character and redraws the message (UPDATE_MESSAGE), so a sheet is never
 * stale for long and no state is kept between clicks: custom_ids are
 * "character:<action>:<ownerId>|<args>". Rolls and changes are posted for the table as follow-up
 * messages, so there's a record of everything done from a sheet (notes are the exception).
 * Only the owner can use the controls.
 */
import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  MessageFlags,
  SeparatorSpacingSize,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIComponentInContainer,
  type APIComponentInMessageActionRow,
  type APIInteractionResponse,
  type APIInteractionResponseCallbackData,
  type APIMessageComponentInteraction,
  type APIModalSubmitInteraction,
  type APISelectMenuOption,
  type APIStringSelectComponent,
} from 'discord-api-types/v10';
import { getCampaignState, updateCampaignState, type CampaignState } from '../db/campaigns.js';
import { getCharacter, updateCharacter, type Character } from '../db/characters.js';
import { listCustomMoves } from '../db/customMoves.js';
import { addItem, getItem, listItems, removeFound, type Item } from '../db/items.js';
import { buttonRow, CUSTOM_ID_MAX, customId, modal, modalValues } from '../discord/components.js';
import type { Effects } from '../discord/followup.js';
import { userId } from '../discord/options.js';
import { EMBED_COLOR, ephemeral, reply } from '../discord/util.js';
import { cryptoRng, type Rng } from '../engine/dice.js';
import type { CustomMove } from '../engine/moves.js';
import { entries, formatEntry, NO_SIDE, sideLabel, type RelationState } from '../engine/relations.js';
import {
  applySet,
  applyShift,
  campaignScope,
  checkLabel,
  clearCheck,
  describeChange,
  formatStat,
  markCheck,
  renderSheet,
  signed,
  statValue,
  type Change,
  type Scope,
  type StatValues,
} from '../engine/sheet.js';
import { spikeMarker } from '../engine/spikes.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { choosableStats, matchStat, type Game, type Move, type Stat } from '../games/index.js';
import { requireTable, type Table } from './context.js';
import { renderItems } from './items.js';
import { CUSTOM, runMove } from './move.js';
import { runRoll } from './roll.js';

const NAME = 'character';
/** Discord's limit on select menu options. */
const MAX_OPTIONS = 25;
/** Room for gear and notes on the sheet; the rest is in /gear list and /notes list. */
const MAX_LIST_TEXT = 1200;
/** Room for an opened move's text; outcomes show when it's rolled. */
const MAX_MOVE_TEXT = 1500;
/** The panel's bonus goes from -3 to +3. */
const MAX_BONUS = 3;

type Checks = Extract<Stat, { type: 'checks' }>;

// --- Rendering ---------------------------------------------------------------------------------

export interface SheetData {
  table: Table;
  character: Character;
  shared: CampaignState;
  gear: Item[];
  notes: Item[];
  customMoves: CustomMove[];
}

export interface SheetOptions {
  /** Show the controls (only on the owner's own sheet). */
  interactive: boolean;
  /** A move opened from a move menu (game move id or "custom:<slug>"), shown with its roll control. */
  openMove?: string;
  /** Bonus for the opened move's roll (+1 forward, -1...), set with the panel's Bonus buttons. */
  bonus?: number;
  /** Show notes: only on the owner's own private sheet (notes may hold secrets). */
  showNotes?: boolean;
}

export async function loadSheet(env: AppEnv, table: Table, ownerId: string): Promise<SheetData | null> {
  const character = await getCharacter(env.DB, table.campaign.id, ownerId);
  if (!character) return null;
  const [gear, notes, shared, customMoves] = await Promise.all([
    listItems(env.DB, character.id, 'gear'),
    listItems(env.DB, character.id, 'note'),
    getCampaignState(env.DB, table.campaign.id),
    listCustomMoves(env.DB, table.campaign.id),
  ]);
  return { table, character, shared, gear, notes, customMoves };
}

/** The sheet's message body: Components V2, so no content or embeds. */
export function sheetMessage(data: SheetData, options: SheetOptions): APIInteractionResponseCallbackData {
  const components = sheetComponents(data, options);
  // Discord rejects a whole message if two components share a custom_id.
  const ids = components
    .flatMap((c) => (c.type === ComponentType.ActionRow ? c.components : []))
    .map((c) => ('custom_id' in c ? c.custom_id : ''));
  const dupe = ids.find((id, i) => id && ids.indexOf(id) !== i);
  if (dupe) throw new Error(`duplicate custom_id on a sheet: ${dupe}`);
  fitText(components);
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [{ type: ComponentType.Container, accent_color: EMBED_COLOR, components }],
    allowed_mentions: { parse: [] },
  };
}

function sheetComponents(data: SheetData, options: SheetOptions): APIComponentInContainer[] {
  const { table, character, shared, gear, notes, customMoves } = data;
  const { game } = table;
  const owner = character.user_id;
  // The campaign id makes old sheets fail clearly after /game set starts a new campaign here.
  const id = (action: string, ...args: string[]) =>
    customId(NAME, action, [owner, String(table.campaign.id), ...args].join('|'));
  const out: APIComponentInContainer[] = [];

  // Header and stats
  // The time makes a pinned or older copy's age obvious (it only redraws when clicked).
  const heading = text(`## ${character.name}\n-# ${game.name} · updated <t:${Math.floor(Date.now() / 1000)}:R>`);
  out.push(
    game.icon
      ? {
          type: ComponentType.Section,
          components: [heading],
          accessory: { type: ComponentType.Thumbnail, media: { url: game.icon } },
        }
      : heading,
  );
  const body = [renderSheet(game, character.stats, (s) => spikeMarker(character.features.spikes, s.id))];
  const relations = renderRelations(game, character.features.relations);
  if (relations) body.push(relations);
  const scope = campaignScope(game);
  const sharedLines = game.campaign_stats.map((s) => `**${s.label} (shared):** ${formatStat(scope, s, shared.stats)}`);
  if (sharedLines.length) body.push(sharedLines.join('\n'));
  out.push(text(body.join('\n\n')));

  if (options.interactive) {
    const mods = game.stats.filter((s) => s.type === 'modifier');
    if (mods.length) {
      out.push(
        row(
          select(
            id('stat'),
            'Roll a stat…',
            mods.slice(0, MAX_OPTIONS).map((s) => ({ label: `+${s.label}`, value: s.id })),
          ),
        ),
      );
    }

    // A Change button per number (opens a form for the amount), and a roll button per die. Buttons,
    // not a menu: a menu that opens a form stays stuck on its choice if the form is cancelled.
    const buttons: APIButtonComponent[] = [];
    const adjustable = (s: Stat) => s.type !== 'die' && s.type !== 'checks';
    for (const [stats, where] of [
      [game.stats, 'c'],
      [game.campaign_stats, 's'],
    ] as const) {
      for (const s of stats.filter(adjustable)) {
        buttons.push(button(`${s.label} ±`, id('chg', where, s.id)));
      }
    }
    for (const s of game.stats) {
      const die = s.type === 'die' ? statValue(game, character.stats, s.id) : undefined;
      if (typeof die === 'string')
        buttons.push(button(`Roll ${s.label} (${die})`, id('die', s.id), ButtonStyle.Primary));
    }
    for (let i = 0; i < buttons.length; i += 5) out.push(row(...buttons.slice(i, i + 5)));

    // Conditions and other boxes.
    for (const s of game.stats) {
      if (s.type !== 'checks') continue;
      const marked = (statValue(game, character.stats, s.id) as string[]) ?? [];
      if (s.choices) {
        const choices = s.choices.slice(0, MAX_OPTIONS);
        if (choices.length) {
          out.push(
            row({
              ...select(
                id('checks', s.id),
                `${s.label}…`,
                choices.map((c) => ({ label: c.label, value: c.id, default: marked.includes(c.id) })),
              ),
              min_values: 0,
              max_values: choices.length,
            }),
          );
        }
      } else if (marked.length) {
        out.push(
          row(
            select(
              id('uncheck', s.id),
              `Clear ${s.label.toLowerCase()}…`,
              marked.slice(0, MAX_OPTIONS).map((m) => ({ label: m.slice(0, 100), value: m.slice(0, 100) })),
            ),
          ),
        );
      }
    }

    // Moves
    const basic = game.moves.filter((m) => m.category === game.categories[0]!.id);
    out.push(separator());
    if (basic.length) {
      out.push(
        row(
          select(
            id('move'),
            `${game.categories[0]!.name}…`,
            basic
              .slice(0, MAX_OPTIONS)
              .map((m) => ({ label: m.name.slice(0, 100), value: m.id, description: rollHint(game, m) })),
          ),
        ),
      );
    }
    if (customMoves.length) {
      out.push(
        row(
          select(
            id('cmove'),
            customMoves.length > MAX_OPTIONS
              ? `Custom moves (first ${MAX_OPTIONS} of ${customMoves.length}; /move has them all)…`
              : 'Custom moves…',
            customMoves.slice(0, MAX_OPTIONS).map((m) => ({
              label: m.name.slice(0, 100),
              value: `${CUSTOM}${m.slug}`,
              description: m.roll ? `Roll ${m.roll}`.slice(0, 100) : 'Read the move',
            })),
          ),
        ),
      );
    }
    if (options.openMove) out.push(...movePanel(data, options.openMove, options.bonus ?? 0, id));
  }

  // Gear and notes
  const lists = [
    gear.length ? `**Gear**\n${clip(renderItems(gear), MAX_LIST_TEXT, '/gear list')}` : '',
    options.showNotes && notes.length ? `**Notes**\n${clip(renderItems(notes), MAX_LIST_TEXT, '/notes list')}` : '',
  ].filter(Boolean);
  if (lists.length) {
    out.push(separator());
    out.push(text(lists.join('\n\n')));
  }

  if (options.interactive) {
    const freeText = game.stats.find((s): s is Checks => s.type === 'checks' && !s.choices);
    out.push(
      row(
        button('Add gear', id('add', 'gear')),
        button('Add note', id('add', 'note')),
        ...(freeText ? [button(`Add ${singular(freeText.label)}`, id('add', 'check', freeText.id))] : []),
        button('Edit sheet', id('edit')),
        button('Refresh', id('sheet')),
      ),
    );
  }
  return out;
}

/** A move opened from a menu: its text, then Roll (or a stat menu for choose-a-stat moves) and Close. */
function movePanel(
  data: SheetData,
  ref: string,
  bonus: number,
  id: (action: string, ...args: string[]) => string,
): APIComponentInContainer[] {
  const { game } = data.table;
  const custom = ref.startsWith(CUSTOM) ? data.customMoves.find((m) => `${CUSTOM}${m.slug}` === ref) : undefined;
  const move = custom ? undefined : game.moves.find((m) => m.id === ref);
  if (!custom && !move) return [];
  const name = (custom ?? move)!.name;
  const shown = text(`### ${name}\n${clip((custom ?? move)!.text, MAX_MOVE_TEXT, '/move')}`);
  const close = button('Close', id('close'));
  if (!move?.roll && !custom?.roll) return [shown, row(close)];

  // Bonus buttons change the bonus carried in the Roll control's id (nothing is stored).
  const b = String(bonus);
  const withBonus = bonus ? ` (${signed(bonus)} bonus)` : '';
  const bonusButtons = [
    button('Bonus −1', id('bonus', ref, String(Math.max(-MAX_BONUS, bonus - 1)))),
    button('Bonus +1', id('bonus', ref, String(Math.min(MAX_BONUS, bonus + 1)))),
  ];
  if (move && (move.roll === 'choose' || (typeof move.roll === 'object' && 'choose' in move.roll))) {
    const stats = choosableStats(game, move).slice(0, MAX_OPTIONS);
    return [
      shown,
      row(
        select(
          id('roll', ref, b),
          `Roll ${name} with…${withBonus}`,
          stats.map((s) => ({ label: `+${s.label}`, value: s.id })),
        ),
      ),
      row(...bonusButtons, close),
    ];
  }
  const how = move ? rollHint(game, move) : `Roll ${custom!.roll}`;
  return [shown, row(button(`${how}${withBonus}`, id('roll', ref, b), ButtonStyle.Primary), ...bonusButtons, close)];
}

/** "**Hx:** Lucky +2, Bob -1" lines for the game's relations that have entries. */
export function renderRelations(game: Game, state: Record<string, RelationState> | undefined): string {
  return game.relations
    .flatMap((r) =>
      (r.sides?.map((s) => s.id) ?? [NO_SIDE]).flatMap((side) => {
        const list = entries(state?.[r.id], side);
        if (!list.length) return [];
        const heading = sideLabel(r, side) ? `${r.label} (${sideLabel(r, side)})` : r.label;
        return [`**${heading}:** ${list.map((e) => formatEntry(r, e)).join(', ')}`];
      }),
    )
    .join('\n');
}

function rollHint(game: Game, move: Move): string {
  const roll = move.roll;
  if (!roll) return 'Read the move';
  if (roll === 'plain') return 'Roll 2d6';
  if (roll === 'choose' || (typeof roll === 'object' && 'choose' in roll)) return 'Roll + a stat you choose';
  if (typeof roll === 'object' && 'dice' in roll) return 'Roll dice';
  const statId = typeof roll === 'object' ? roll.count : roll;
  const label = game.stats.find((s) => s.id === statId)?.label ?? statId;
  return typeof roll === 'object' ? `Roll + ${label} marked` : `Roll +${label}`;
}

// --- Handling clicks ---------------------------------------------------------------------------

interface Click {
  interaction: APIMessageComponentInteraction | APIModalSubmitInteraction;
  env: AppEnv;
  table: Table;
  owner: string;
  args: string[];
  effects: Effects;
  rng: Rng;
}

/** Parses "<ownerId>|<campaignId>|<args>": turns away anyone but the owner, and sheets of an old campaign. */
async function start(
  interaction: APIMessageComponentInteraction | APIModalSubmitInteraction,
  env: AppEnv,
  payload: string,
  effects: Effects,
  rng: Rng,
): Promise<Click | APIInteractionResponse> {
  const [owner = '', campaignId = '', ...args] = payload.split('|');
  const table = await requireTable(interaction, env);
  if (campaignId !== String(table.campaign.id)) {
    return ephemeral(
      "This sheet is from a campaign this channel isn't playing any more. Open a current one with `/character show`.",
    );
  }
  if (owner !== userId(interaction)) {
    const character = await getCharacter(env.DB, table.campaign.id, owner);
    return ephemeral(
      `This is ${character ? `**${character.name}**'s` : "someone else's"} sheet. Open yours with \`/character show\`.`,
    );
  }
  return { interaction, env, table, owner, args, effects, rng };
}

/** Redraw the sheet in place. */
async function update(click: Click, openMove?: string, bonus?: number): Promise<APIInteractionResponse> {
  const data = await loadSheet(click.env, click.table, click.owner);
  if (!data) throw new UserError("This character doesn't exist any more. Create one with `/character new`.");
  return {
    type: InteractionResponseType.UpdateMessage,
    data: sheetMessage(data, { interactive: true, openMove, bonus, showNotes: isPrivate(click.interaction) }),
  };
}

/** Whether the clicked sheet is a private (ephemeral) message. */
function isPrivate(interaction: APIMessageComponentInteraction | APIModalSubmitInteraction): boolean {
  return ((interaction.message?.flags ?? 0) & MessageFlags.Ephemeral) !== 0;
}

/** A custom_id for this click's owner and campaign. */
const clickId = (click: Click, action: string, ...args: string[]) =>
  customId(NAME, action, [click.owner, String(click.table.campaign.id), ...args].join('|'));

/** Post a /roll or /move result for the table (the sheet updates with the response). */
function post(click: Click, response: APIInteractionResponse, privately = false) {
  if (response.type !== InteractionResponseType.ChannelMessageWithSource || !response.data) return;
  click.effects.followUp(privately ? { ...response.data, flags: MessageFlags.Ephemeral } : response.data);
}

/** Button clicks and select choices on a sheet. */
export async function sheetComponent(
  interaction: APIMessageComponentInteraction,
  env: AppEnv,
  action: string,
  payload: string,
  effects: Effects,
  rng: Rng = cryptoRng,
): Promise<APIInteractionResponse> {
  const click = await start(interaction, env, payload, effects, rng);
  if (!('args' in click)) return click;
  const { game, campaign } = click.table;
  const [a1 = '', a2 = ''] = click.args;
  const values = 'values' in interaction.data ? interaction.data.values : [];

  switch (action) {
    case 'sheet': // Refresh
    case 'close': // close an opened move
      return update(click);

    case 'stat': // Roll a stat
      post(click, await runRoll(interaction, env, rng, `+${values[0] ?? ''}`));
      return update(click);

    case 'move': // open the move in the sheet; rolling it is a separate click
    case 'cmove':
      return update(click, values[0]);

    case 'roll': {
      // the opened move's Roll button, or its stat menu; a2 is the bonus
      const bonus = Number(a2) || 0;
      post(
        click,
        await runMove(interaction, env, rng, { ref: a1, stat: values[0], bonus: bonus ? signed(bonus) : undefined }),
      );
      return update(click);
    }

    case 'bonus':
      return update(click, a1, Number(a2) || 0);

    case 'die': {
      const stat = game.stats.find((s) => s.id === a1);
      const die = stat
        ? statValue(game, (await getCharacter(env.DB, campaign.id, click.owner))?.stats ?? {}, stat.id)
        : undefined;
      if (typeof die !== 'string') throw new UserError('Set that die first, e.g. with `/stat set`.');
      // Prefer the game's own move for it (Dungeon World's Deal Damage) for its text.
      const move = game.moves.find((m) => typeof m.roll === 'object' && 'dice' in m.roll && m.roll.dice === a1);
      post(
        click,
        move ? await runMove(interaction, env, rng, { ref: move.id }) : await runRoll(interaction, env, rng, die),
      );
      return update(click);
    }

    case 'chg': {
      const { stat, scope, current } = await numberStat(click, a1, a2);
      return modal(
        clickId(click, 'chg', a1, a2),
        stat.type === 'clock'
          ? `Change ${stat.label} (step ${statValue(scope, current, stat.id)} of ${stat.labels.length - 1})`
          : `Change ${stat.label} (now ${formatStat(scope, stat, current)})`,
        [
          {
            id: 'amount',
            label: 'Amount',
            description:
              stat.type === 'clock'
                ? `Move the clock with a sign (+1, -2), or set its step with = (=0 to =${stat.labels.length - 1}).`
                : a1 === 'c'
                  ? 'Add or subtract (+1, -3), set with = (=12, =-1), or several: danger+1 savior-1'
                  : 'Add or subtract with a sign (+1, -3), or set it with = (=12, =-1).',
            required: true,
            maxLength: 10,
          },
          {
            id: 'note',
            label: 'Note (optional)',
            description: 'Shown with the change.',
            ...(stat.change_hint ? { placeholder: `e.g. ${stat.change_hint}` } : {}),
            maxLength: 100,
          },
        ],
      );
    }

    case 'undo':
      return undo(click);

    case 'checks': {
      // Apply only what the player toggled on this message, so an older sheet can't undo a /mark.
      const stat = checksStat(game, a1);
      const shown = shownDefaults(interaction);
      const updated = await updateCharacter<string[]>(env.DB, campaign.id, click.owner, (c) => {
        const current = (statValue(game, c.stats, stat.id) as string[]) ?? [];
        const was = shown ?? current;
        const add = values.filter((v) => !was.includes(v));
        const remove = was.filter((v) => !values.includes(v));
        const next = stat
          .choices!.map((ch) => ch.id)
          .filter((i) => (current.includes(i) || add.includes(i)) && !remove.includes(i));
        return { stats: { ...c.stats, [stat.id]: next }, result: current };
      });
      if (updated) {
        const chosen = (updated.after.stats[stat.id] as string[]) ?? [];
        const label = (ids: string[]) => ids.map((i) => checkLabel(stat, i)).join(', ');
        const marked = chosen.filter((i) => !updated.result.includes(i));
        const cleared = updated.result.filter((i) => !chosen.includes(i));
        const parts = [
          marked.length ? `marked ${label(marked)}` : '',
          cleared.length ? `cleared ${label(cleared)}` : '',
        ];
        if (marked.length || cleared.length)
          log(
            click,
            updated.after.name,
            `${cap(parts.filter(Boolean).join('; '))}.`,
            undoRow(click, 'k', stat.id, marked.join('.'), cleared.join('.')),
          );
      }
      return update(click);
    }

    case 'uncheck': {
      const stat = checksStat(game, a1);
      const updated = await updateCharacter<string | null>(env.DB, campaign.id, click.owner, (c) => {
        const marked = (statValue(game, c.stats, stat.id) as string[]) ?? [];
        const entry = marked.find((m) => m.slice(0, 100) === values[0]);
        if (entry === undefined) return { result: null };
        return { stats: clearCheck(game, c.stats, stat, entry).values, result: entry };
      });
      if (updated?.result) log(click, updated.after.name, `Cleared ${updated.result}.`);
      return update(click);
    }

    case 'add': {
      const what = a1 === 'gear' ? 'gear' : a1 === 'note' ? 'note' : 'check';
      const label = what === 'check' ? singular(checksStat(game, a2).label) : what;
      return modal(clickId(click, 'add', ...click.args), `Add ${label}`, [
        {
          id: 'text',
          label: cap(label),
          required: true,
          paragraph: what === 'note',
          maxLength: what === 'check' ? 100 : 300,
        },
      ]);
    }

    case 'edit': {
      const character = await getCharacter(env.DB, campaign.id, click.owner);
      if (!character) throw new UserError("This character doesn't exist any more.");
      return editForm(game, character, true);
    }
  }
  throw new UserError('That control is no longer supported. Open a new sheet with `/character show`.');
}

/** Form submissions opened from a sheet (Change, Add gear/note/condition). Edit sheet is /character edit's. */
export async function sheetModal(
  interaction: APIModalSubmitInteraction,
  env: AppEnv,
  action: string,
  payload: string,
  effects: Effects,
): Promise<APIInteractionResponse> {
  const click = await start(interaction, env, payload, effects, cryptoRng);
  if (!('args' in click)) return click;
  if (action === 'chg') return changeNumber(click);
  const { game, campaign } = click.table;
  const [what = '', statId = ''] = click.args;
  const entry = (modalValues(interaction.data).get('text') ?? '').trim();
  if (!entry) throw new UserError('Write something to add.');

  if (what === 'gear' || what === 'note') {
    const character = await getCharacter(env.DB, campaign.id, click.owner);
    if (!character) throw new UserError("This character doesn't exist any more.");
    const item = await addItem(env.DB, character.id, what, entry);
    // Notes may be private, so only gear is posted.
    if (what === 'gear') {
      log(click, character.name, `Added gear ${item.position}: ${item.text}`, undoRow(click, 'g', String(item.id)));
    }
  } else {
    const stat = checksStat(game, statId);
    const updated = await updateCharacter(env.DB, campaign.id, click.owner, (c) => ({
      stats: markCheck(game, c.stats, stat, entry).values,
      result: null,
    }));
    if (updated) log(click, updated.after.name, `Marked ${entry.slice(0, 100)}.`);
  }
  return update(click);
}

/** /character edit's form: the name and every stat, one per line. `fromSheet` redraws the sheet after. */
export function editForm(game: Game, character: Character, fromSheet: boolean): APIInteractionResponse {
  return modal(customId(NAME, 'edit', fromSheet ? 'sheet' : ''), `Edit ${character.name}`, [
    { id: 'name', label: 'Name', required: true, maxLength: 80, value: character.name },
    {
      id: 'stats',
      label: 'Stats',
      description: `One per line: stat and value. Stats: ${game.stats.map((s) => s.id).join(', ')}`,
      paragraph: true,
      maxLength: 1000,
      value: statLines(game, character),
    },
  ]);
}

/** The character's stats as editable "id value" lines (unset dice and checks are left out). */
function statLines(game: Game, character: Character): string {
  return game.stats
    .flatMap((s) => {
      if (s.type === 'checks') return [];
      const v = statValue(game, character.stats, s.id);
      if (v === undefined || v === '') return [];
      return [`${s.id} ${s.type === 'modifier' && typeof v === 'number' ? signed(v) : v}`];
    })
    .join('\n');
}

/** Redraw the owner's sheet after the edit form, if it was opened from one. */
export async function sheetAfterEdit(
  interaction: APIModalSubmitInteraction,
  env: AppEnv,
  table: Table,
  summary: APIInteractionResponse,
  effects: Effects,
): Promise<APIInteractionResponse> {
  const click: Click = { interaction, env, table, owner: userId(interaction), args: [], effects, rng: cryptoRng };
  const changed =
    summary.type === InteractionResponseType.ChannelMessageWithSource &&
    summary.data?.embeds?.[0]?.description !== 'No changes.';
  if (changed) post(click, summary);
  return update(click);
}

// --- Changing numbers --------------------------------------------------------------------------

/** A number stat on the character ("c") or shared by the table ("s"), with its current values. Dice and checks aren't numbers. */
async function numberStat(click: Click, where: string, statId: string) {
  const { game, campaign } = click.table;
  const scope: Scope = where === 's' ? campaignScope(game) : game;
  const stat = scope.stats.find((s) => s.id === statId);
  if (!stat || stat.type === 'die' || stat.type === 'checks') {
    throw new UserError(`${game.name} has no \`${statId}\` to change.`);
  }
  const current =
    where === 's'
      ? (await getCampaignState(click.env.DB, campaign.id)).stats
      : ((await getCharacter(click.env.DB, campaign.id, click.owner))?.stats ?? {});
  return { stat, scope, current };
}

interface Wanted {
  stat: Stat;
  setting: boolean;
  amount: string;
}

/**
 * The Change form. "+1"/"-3" add or subtract and "=12"/"=-1" set the clicked stat; on a character
 * the field also takes several stats, like "danger+1 savior-1" (Masks Influence). A bare number is
 * refused: it's too easy to mean +1. Posts the change with an Undo button.
 */
async function changeNumber(click: Click): Promise<APIInteractionResponse> {
  const [where = '', statId = ''] = click.args;
  const { campaign } = click.table;
  const { stat, scope } = await numberStat(click, where, statId);
  const form = modalValues((click.interaction as APIModalSubmitInteraction).data);
  const typed = (form.get('amount') ?? '').trim();
  const note = (form.get('note') ?? '')
    .replace(/[*_~`|\n]/g, '')
    .trim()
    .slice(0, 100);
  const wanted = parseWanted(scope, stat, typed, where === 'c');
  const apply = (values: StatValues) => {
    let next = values;
    const changes: Change[] = [];
    for (const w of wanted) {
      const a = [{ token: w.stat.id, value: w.amount }];
      const applied = w.setting ? applySet(scope, next, a) : applyShift(scope, next, a);
      next = applied.values;
      changes.push(...applied.changes);
    }
    return { values: next, changes };
  };

  let changes: Change[];
  let before: StatValues;
  let after: StatValues;
  let name: string;
  if (where === 's') {
    const done = await updateCampaignState(click.env.DB, campaign.id, (st) => {
      const applied = apply(st.stats);
      return { state: { ...st, stats: applied.values }, result: applied.changes };
    });
    changes = done.result;
    before = done.before.stats;
    after = done.after.stats;
    name = (await getCharacter(click.env.DB, campaign.id, click.owner))?.name ?? 'Someone';
  } else {
    const done = await updateCharacter<Change[]>(click.env.DB, campaign.id, click.owner, (c) => {
      const applied = apply(c.stats);
      return { stats: applied.values, result: applied.changes };
    });
    if (!done) throw new UserError("This character doesn't exist any more.");
    changes = done.result;
    before = done.before.stats;
    after = done.after.stats;
    name = done.after.name;
  }
  // Net change per stat (a stat named twice counts once), skipping ones that didn't move.
  const net = new Map<string, { stat: Stat; from: number; to: number }>();
  for (const c of changes) {
    const prev = net.get(c.stat.id);
    net.set(c.stat.id, { stat: c.stat, from: prev ? prev.from : (c.from as number), to: c.to as number });
  }
  const moved = [...net.values()].filter((n) => n.from !== n.to);
  if (moved.length) {
    const lines = moved.map(
      (n) =>
        `${describeChange(scope, { stat: n.stat, from: n.from, to: n.to }, before, after)}${where === 's' ? ' (shared)' : ''}`,
    );
    const undoArgs = moved.map((n) => `${n.stat.id}:${n.from}:${n.to}`).join(',');
    // The first line is struck through on Undo, so keep all the changes on it.
    log(click, name, `${lines.join(' · ')}${note ? `\n*${note}*` : ''}`, undoRow(click, 'n', where, undoArgs));
  }
  return update(click);
}

function parseWanted(scope: Scope, clicked: Stat, typed: string, allowOthers: boolean): Wanted[] {
  const compact = typed.replace(/\s+/g, '');
  const single = /^(=)?([+-]?\d{1,6})$/.exec(compact);
  if (single) {
    const [, eq, amount = ''] = single;
    if (!eq && !/^[+-]/.test(amount)) {
      throw new UserError(
        `Did you mean \`+${amount}\` or \`=${amount}\`? Write \`+1\` or \`-3\` to add or subtract, or \`=${amount}\` to set ${clicked.label}.`,
      );
    }
    return [{ stat: clicked, setting: !!eq, amount }];
  }
  const tokens = typed.split(/[\s,;]+/).filter(Boolean);
  const parsed = tokens.map((t) => /^([a-z][a-z0-9_]*)(=)?([+-]?\d{1,6})$/i.exec(t));
  if (!allowOthers || !tokens.length || parsed.some((m) => !m)) {
    throw new UserError(
      `Write \`+1\` or \`-3\` to add or subtract, or \`=12\` to set ${clicked.label}${allowOthers ? '. To change several stats, write them like `danger+1 savior-1`.' : '.'}`,
    );
  }
  return parsed.map((m) => {
    const [, token = '', eq, amount = ''] = m!;
    const stat = matchStat(scope.stats, token);
    if (!stat || stat.type === 'die' || stat.type === 'checks')
      throw new UserError(`There's no stat \`${token}\` to change here.`);
    if (!eq && !/^[+-]/.test(amount))
      throw new UserError(`Write \`${token}+${amount}\` to add, or \`${token}=${amount}\` to set.`);
    return { stat, setting: !!eq, amount };
  });
}

/** An Undo button for a posted change, if its id fits (100 characters). */
function undoRow(click: Click, kind: string, ...args: string[]) {
  const id = clickId(click, 'undo', kind, ...args);
  return id.length <= CUSTOM_ID_MAX ? buttonRow('Undo', id) : undefined;
}

/**
 * Undo on a posted change. Puts things back only if nothing has changed them since:
 *   n|<where>|<stat>:<from>:<to>,...   numbers
 *   k|<stat>|<marked ids>|<cleared ids>  fixed-choice checks (ids joined with ".")
 *   g|<item id>                         added gear
 */
async function undo(click: Click): Promise<APIInteractionResponse> {
  const { game, campaign } = click.table;
  const [kind = '', a = '', b = '', c = ''] = click.args;
  const changed = 'That has changed since, so I left it alone. Change it from your sheet.';

  if (kind === 'n') {
    const scope: Scope = a === 's' ? campaignScope(game) : game;
    const items = b.split(',').map((x) => {
      const [id = '', from, to] = x.split(':');
      const stat = scope.stats.find((s) => s.id === id);
      if (!stat || !Number.isInteger(Number(from)) || !Number.isInteger(Number(to))) {
        throw new UserError("That change can't be undone.");
      }
      return { stat, from: Number(from), to: Number(to) };
    });
    const revert = (values: StatValues) => {
      if (items.some((i) => statValue(scope, values, i.stat.id) !== i.to)) throw new UserError(changed);
      // Through applySet, so bounds that depend on other stats (XP max from Level) still hold.
      return applySet(
        scope,
        values,
        items.map((i) => ({ token: i.stat.id, value: String(i.from) })),
      ).values;
    };
    if (a === 's') {
      await updateCampaignState(click.env.DB, campaign.id, (st) => ({
        state: { ...st, stats: revert(st.stats) },
        result: null,
      }));
    } else {
      await updateCharacter(click.env.DB, campaign.id, click.owner, (ch) => ({
        stats: revert(ch.stats),
        result: null,
      }));
    }
  } else if (kind === 'k') {
    const stat = checksStat(game, a);
    const marked = b ? b.split('.') : [];
    const cleared = c ? c.split('.') : [];
    await updateCharacter(click.env.DB, campaign.id, click.owner, (ch) => {
      const current = (statValue(game, ch.stats, stat.id) as string[]) ?? [];
      if (marked.some((m) => !current.includes(m)) || cleared.some((m) => current.includes(m))) {
        throw new UserError(changed);
      }
      const next = stat
        .choices!.map((x) => x.id)
        .filter((i) => (current.includes(i) && !marked.includes(i)) || cleared.includes(i));
      return { stats: { ...ch.stats, [stat.id]: next }, result: null };
    });
  } else if (kind === 'g') {
    const character = await getCharacter(click.env.DB, campaign.id, click.owner);
    const item = character ? await getItem(click.env.DB, character.id, Number(a)) : null;
    if (!character || !item) throw new UserError(changed);
    await removeFound(click.env.DB, character.id, 'gear', item);
  } else {
    throw new UserError("That change can't be undone.");
  }
  // Strike through the posted change and drop its button.
  const embed = (click.interaction as APIMessageComponentInteraction).message.embeds[0];
  return {
    type: InteractionResponseType.UpdateMessage,
    data: { embeds: embed ? [{ ...embed, description: struck(embed.description ?? '') }] : [], components: [] },
  };
}

/** The posted change with its first line (the change, not the note) struck through. */
function struck(description: string): string {
  const [first = '', ...rest] = description.split('\n');
  return [`~~${first}~~ · undone`, ...rest].join('\n');
}

/** Post a change for the table, like /stat does. */
function log(click: Click, name: string, description: string, components?: APIActionRowComponent<APIButtonComponent>) {
  const message = reply(
    { author: { name }, description, footer: { text: click.table.game.name } },
    components ? { components: [components] } : {},
  );
  post(click, message);
}

// --- Helpers -----------------------------------------------------------------------------------

/** The options a select showed as chosen on the clicked message (undefined if it can't be found). */
function shownDefaults(interaction: APIMessageComponentInteraction): string[] | undefined {
  const target = interaction.data.custom_id;
  let found: string[] | undefined;
  const visit = (c: unknown) => {
    if (!c || typeof c !== 'object' || found) return;
    const o = c as { custom_id?: string; options?: { value: string; default?: boolean }[]; components?: unknown[] };
    if (o.custom_id === target && o.options) found = o.options.filter((x) => x.default).map((x) => x.value);
    o.components?.forEach(visit);
  };
  (interaction.message?.components ?? []).forEach(visit);
  return found;
}

/**
 * Discord allows about 4000 characters of text per message. Count labels, placeholders and menu
 * options too (to be safe), then shorten the longest text display until it fits.
 */
const MAX_MESSAGE_TEXT = 3900;
function fitText(components: APIComponentInContainer[]) {
  const texts = components.flatMap((c) =>
    c.type === ComponentType.TextDisplay ? [c] : c.type === ComponentType.Section ? c.components : [],
  );
  const controls = components
    .flatMap((c) => (c.type === ComponentType.ActionRow ? c.components : []))
    .reduce((n, c) => {
      if (c.type === ComponentType.Button) return n + ('label' in c ? (c.label ?? '').length : 0);
      if (c.type === ComponentType.StringSelect) {
        return (
          n +
          (c.placeholder ?? '').length +
          c.options.reduce((m, o) => m + o.label.length + (o.description ?? '').length, 0)
        );
      }
      return n;
    }, 0);
  let over = texts.reduce((n, t) => n + t.content.length, 0) + controls - MAX_MESSAGE_TEXT;
  while (over > 0) {
    const longest = texts.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    const keep = Math.max(0, longest.content.length - over - 2);
    over -= longest.content.length - keep - 2;
    longest.content = `${longest.content.slice(0, keep)} …`;
  }
}

function checksStat(game: Game, id: string): Checks {
  const stat = game.stats.find((s): s is Checks => s.id === id && s.type === 'checks');
  if (!stat) throw new UserError(`${game.name} has no \`${id}\` to mark.`);
  return stat;
}

const text = (content: string) => ({ type: ComponentType.TextDisplay as const, content });

const separator = () => ({
  type: ComponentType.Separator as const,
  divider: true,
  spacing: SeparatorSpacingSize.Small,
});

function row(...components: APIComponentInMessageActionRow[]): APIActionRowComponent<APIComponentInMessageActionRow> {
  return { type: ComponentType.ActionRow, components };
}

function button(
  label: string,
  id: string,
  style: ButtonStyle.Primary | ButtonStyle.Secondary = ButtonStyle.Secondary,
): APIButtonComponent {
  if (id.length > CUSTOM_ID_MAX) throw new Error(`custom_id too long: ${id}`);
  return { type: ComponentType.Button, style, label: label.slice(0, 80), custom_id: id };
}

function select(id: string, placeholder: string, options: APISelectMenuOption[]): APIStringSelectComponent {
  if (id.length > CUSTOM_ID_MAX) throw new Error(`custom_id too long: ${id}`);
  return { type: ComponentType.StringSelect, custom_id: id, placeholder: placeholder.slice(0, 150), options };
}

function clip(s: string, max: number, more: string): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max).replace(/\n[^\n]*$/, '')}\n… (see \`${more}\`)`;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
/** "Conditions" -> "condition" for button labels. */
const singular = (label: string) => label.toLowerCase().replace(/s$/, '');
