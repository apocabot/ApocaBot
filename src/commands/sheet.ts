/**
 * The interactive character sheet (/character show): one Components V2 message with the
 * character's stats and controls to roll, adjust tracks, mark conditions and add gear or notes.
 *
 * Built from the game's YAML, so every game gets a sheet without game-specific code:
 *   modifier stats      -> "Roll a stat" select (and the stat picker for choose-a-stat moves)
 *   counters/tracks/clocks (character and shared) -> − / + buttons
 *   die stats           -> a "Roll <die>" button
 *   checks with choices -> a multi-select; free-text checks -> "Add condition" + a clear select
 *   basic moves, custom moves -> one select each
 *
 * Every click re-reads the character and redraws the message (UPDATE_MESSAGE), so a sheet is never
 * stale for long and no state is kept between clicks: custom_ids are
 * "character:<action>:<ownerId>|<args>". Rolls are posted for the table as a follow-up message.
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
import { addItem, listItems, type Item } from '../db/items.js';
import { CUSTOM_ID_MAX, customId, modal, modalValues } from '../discord/components.js';
import type { Effects } from '../discord/followup.js';
import { userId } from '../discord/options.js';
import { EMBED_COLOR, ephemeral } from '../discord/util.js';
import { cryptoRng, type Rng } from '../engine/dice.js';
import type { CustomMove } from '../engine/moves.js';
import { entries, formatEntry, NO_SIDE, sideLabel, type RelationState } from '../engine/relations.js';
import {
  campaignScope,
  clearCheck,
  formatStat,
  markCheck,
  renderSheet,
  shiftOne,
  statValue,
  signed,
} from '../engine/sheet.js';
import { spikeMarker } from '../engine/spikes.js';
import type { AppEnv } from '../env.js';
import { UserError } from '../errors.js';
import { choosableStats, type Game, type Move, type Stat } from '../games/index.js';
import { requireTable, type Table } from './context.js';
import { renderItems } from './items.js';
import { CUSTOM, runMove } from './move.js';
import { runRoll } from './roll.js';

const NAME = 'character';
/** Discord's limit on select menu options. */
const MAX_OPTIONS = 25;
/** Room for gear and notes on the sheet; the rest is in /gear list and /notes list. */
const MAX_LIST_TEXT = 1200;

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
  /** A choose-a-stat move waiting for its stat: the stat select asks for it instead. */
  pendingMove?: Move;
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
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [
      { type: ComponentType.Container, accent_color: EMBED_COLOR, components: sheetComponents(data, options) },
    ],
    allowed_mentions: { parse: [] },
  };
}

function sheetComponents(data: SheetData, options: SheetOptions): APIComponentInContainer[] {
  const { table, character, shared, gear, notes, customMoves } = data;
  const { game } = table;
  const owner = character.user_id;
  const id = (action: string, ...args: string[]) => customId(NAME, action, [owner, ...args].join('|'));
  const out: APIComponentInContainer[] = [];

  // Header and stats
  const heading = text(`## ${character.name}\n-# ${game.name}`);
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
    // Roll a stat, or pick the stat for a pending choose-a-stat move.
    const pending = options.pendingMove;
    const stats = pending ? choosableStats(game, pending) : game.stats.filter((s) => s.type === 'modifier');
    if (stats.length) {
      out.push(
        row(
          select(
            pending ? id('mstat', pending.id) : id('stat'),
            pending ? `Roll ${pending.name} with…` : 'Roll a stat…',
            stats.slice(0, MAX_OPTIONS).map((s) => ({ label: `+${s.label}`, value: s.id })),
          ),
        ),
      );
    }

    // − / + for numbers, and a roll button for dice.
    const buttons: APIButtonComponent[] = [];
    const adjustable = (s: Stat) => s.type === 'counter' || s.type === 'track' || s.type === 'clock';
    for (const [stats, where] of [
      [game.stats, 'c'],
      [game.campaign_stats, 's'],
    ] as const) {
      for (const s of stats.filter(adjustable)) {
        buttons.push(
          button(`${s.label} −`, id('adj', where, s.id, '-1')),
          button(`${s.label} +`, id('adj', where, s.id, '1')),
        );
      }
    }
    for (const s of game.stats) {
      const die = s.type === 'die' ? statValue(game, character.stats, s.id) : undefined;
      if (typeof die === 'string')
        buttons.push(button(`Roll ${s.label} (${die})`, id('die', s.id), ButtonStyle.Primary));
    }
    // Rows of 4 keep each − / + pair together.
    for (let i = 0; i < buttons.length; i += 4) out.push(row(...buttons.slice(i, i + 4)));

    // Conditions and other boxes.
    for (const s of game.stats) {
      if (s.type !== 'checks') continue;
      const marked = (statValue(game, character.stats, s.id) as string[]) ?? [];
      if (s.choices) {
        out.push(
          row({
            ...select(
              id('checks', s.id),
              `${s.label}…`,
              s.choices.map((c) => ({ label: c.label, value: c.id, default: marked.includes(c.id) })),
            ),
            min_values: 0,
            max_values: s.choices.length,
          }),
        );
      } else if (marked.length) {
        out.push(
          row(
            select(
              id('uncheck', s.id),
              `Clear ${s.label.toLowerCase()}…`,
              marked.slice(0, MAX_OPTIONS).map((m, i) => ({ label: m.slice(0, 100), value: String(i) })),
            ),
          ),
        );
      }
    }

    // Moves
    const basic = game.moves.filter((m) => m.category === game.categories[0]!.id);
    out.push(separator());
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
    if (customMoves.length) {
      out.push(
        row(
          select(
            id('move'),
            'Custom moves…',
            customMoves.slice(0, MAX_OPTIONS).map((m) => ({
              label: m.name.slice(0, 100),
              value: `${CUSTOM}${m.slug}`,
              description: m.roll ? `Roll ${m.roll}`.slice(0, 100) : 'Read the move',
            })),
          ),
        ),
      );
    }
  }

  // Gear and notes
  const lists = [
    gear.length ? `**Gear**\n${clip(renderItems(gear), MAX_LIST_TEXT, '/gear list')}` : '',
    notes.length ? `**Notes**\n${clip(renderItems(notes), MAX_LIST_TEXT, '/notes list')}` : '',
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

/** Parses "<ownerId>|<args>" and turns away anyone but the owner. */
async function start(
  interaction: APIMessageComponentInteraction | APIModalSubmitInteraction,
  env: AppEnv,
  payload: string,
  effects: Effects,
  rng: Rng,
): Promise<Click | APIInteractionResponse> {
  const [owner = '', ...args] = payload.split('|');
  const table = await requireTable(interaction, env);
  if (owner !== userId(interaction)) {
    const character = await getCharacter(env.DB, table.campaign.id, owner);
    return ephemeral(
      `This is ${character ? `**${character.name}**'s` : "someone else's"} sheet. Open yours with \`/character show\`.`,
    );
  }
  return { interaction, env, table, owner, args, effects, rng };
}

/** Redraw the sheet in place. */
async function update(click: Click, pendingMove?: Move): Promise<APIInteractionResponse> {
  const data = await loadSheet(click.env, click.table, click.owner);
  if (!data) throw new UserError("This character doesn't exist any more. Create one with `/character new`.");
  return {
    type: InteractionResponseType.UpdateMessage,
    data: sheetMessage(data, { interactive: true, pendingMove }),
  };
}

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
  const [a1 = '', a2 = '', a3 = ''] = click.args;
  const values = 'values' in interaction.data ? interaction.data.values : [];

  switch (action) {
    case 'sheet':
      return update(click);

    case 'stat': // Roll a stat
      post(click, await runRoll(interaction, env, rng, `+${values[0] ?? ''}`));
      return update(click);

    case 'move': {
      const ref = values[0] ?? '';
      const move = game.moves.find((m) => m.id === ref);
      if (move && (move.roll === 'choose' || (typeof move.roll === 'object' && 'choose' in move.roll))) {
        return update(click, move); // ask for the stat first
      }
      // Moves that don't roll are a lookup: show them only to the player.
      post(click, await runMove(interaction, env, rng, { ref }), !!move && !move.roll);
      return update(click);
    }

    case 'mstat': // the stat for a pending choose-a-stat move
      post(click, await runMove(interaction, env, rng, { ref: a1, stat: values[0] }));
      return update(click);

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

    case 'adj': {
      const delta = Number(a3) || 0;
      if (a1 === 's') {
        const stat = game.campaign_stats.find((s) => s.id === a2);
        if (!stat) throw new UserError(`${game.name} has no shared stat \`${a2}\`.`);
        await updateCampaignState(env.DB, campaign.id, (st) => {
          const values = { ...st.stats };
          shiftOne(campaignScope(game), values, stat, delta);
          return { state: { ...st, stats: values }, result: null };
        });
      } else {
        const stat = game.stats.find((s) => s.id === a2);
        if (!stat) throw new UserError(`${game.name} has no stat \`${a2}\`.`);
        await updateCharacter(env.DB, campaign.id, click.owner, (c) => {
          const values = { ...c.stats };
          shiftOne(game, values, stat, delta);
          return { stats: values, result: null };
        });
      }
      return update(click);
    }

    case 'checks': {
      const stat = checksStat(game, a1);
      const chosen = stat.choices!.filter((c) => values.includes(c.id)).map((c) => c.id);
      await updateCharacter(env.DB, campaign.id, click.owner, (c) => ({
        stats: { ...c.stats, [stat.id]: chosen },
        result: null,
      }));
      return update(click);
    }

    case 'uncheck': {
      const stat = checksStat(game, a1);
      await updateCharacter(env.DB, campaign.id, click.owner, (c) => {
        const marked = (statValue(game, c.stats, stat.id) as string[]) ?? [];
        const entry = marked[Number(values[0])];
        if (entry === undefined) return { result: null };
        return { stats: clearCheck(game, c.stats, stat, entry).values, result: null };
      });
      return update(click);
    }

    case 'add': {
      const what = a1 === 'gear' ? 'gear' : a1 === 'note' ? 'note' : 'check';
      const label = what === 'check' ? singular(checksStat(game, a2).label) : what;
      return modal(customId(NAME, 'add', [click.owner, ...click.args].join('|')), `Add ${label}`, [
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

/** Form submissions opened from a sheet (Add gear/note/condition). Edit sheet is handled with /character edit. */
export async function sheetModal(
  interaction: APIModalSubmitInteraction,
  env: AppEnv,
  payload: string,
  effects: Effects,
): Promise<APIInteractionResponse> {
  const click = await start(interaction, env, payload, effects, cryptoRng);
  if (!('args' in click)) return click;
  const { game, campaign } = click.table;
  const [what = '', statId = ''] = click.args;
  const entry = (modalValues(interaction.data).get('text') ?? '').trim();
  if (!entry) throw new UserError('Write something to add.');

  if (what === 'gear' || what === 'note') {
    const character = await getCharacter(env.DB, campaign.id, click.owner);
    if (!character) throw new UserError("This character doesn't exist any more.");
    await addItem(env.DB, character.id, what, entry);
  } else {
    const stat = checksStat(game, statId);
    await updateCharacter(env.DB, campaign.id, click.owner, (c) => ({
      stats: markCheck(game, c.stats, stat, entry).values,
      result: null,
    }));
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
): Promise<APIInteractionResponse> {
  return update({
    interaction,
    env,
    table,
    owner: userId(interaction),
    args: [],
    effects: { followUp() {} },
    rng: cryptoRng,
  });
}

// --- Helpers -----------------------------------------------------------------------------------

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
