import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  ButtonStyle,
  ComponentType,
  InteractionContextType,
  InteractionResponseType,
  type APIButtonComponent,
  type APIInteraction,
  type APIInteractionResponse,
} from 'discord-api-types/v10';
import {
  channelsOf,
  countCharacters,
  getCampaignState,
  linkChannel,
  previousCampaigns,
  startCampaign,
  updateCampaignState,
  type PreviousCampaign,
} from '../db/campaigns.js';
import { customId } from '../discord/components.js';
import type { AppEnv } from '../env.js';
import { campaignScope, formatStat } from '../engine/sheet.js';
import { channelId, parseOptions } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { allGames, getGame, type Game } from '../games/index.js';
import { findTable, statExample, type Table } from './context.js';
import type { Command } from './types.js';

export const gameCommand: Command = {
  definition: {
    name: 'game',
    description: 'Choose or show the game this channel is playing',
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'set',
        description: 'Start a campaign of a game in this channel',
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'game',
            description: 'The game to play',
            required: true,
            choices: allGames.map((g) => ({ name: g.name, value: g.id })),
          },
        ],
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'load',
        description: 'Go back to a campaign this channel played before (its characters are kept)',
      },
      { type: ApplicationCommandOptionType.Subcommand, name: 'info', description: 'Show what this channel is playing' },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'option',
        description: "Turn one of the game's optional rules on or off for this campaign",
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'rule',
            description: 'Which rule',
            required: true,
            autocomplete: true,
          },
          { type: ApplicationCommandOptionType.Boolean, name: 'on', description: 'On or off', required: true },
        ],
      },
    ],
    integration_types: [ApplicationIntegrationType.GuildInstall],
    contexts: [InteractionContextType.Guild],
  },

  async execute({ interaction, env }) {
    const opts = parseOptions(interaction.data.options);
    const table = await findTable(interaction, env);

    if (opts.subcommand === 'set') {
      const game = getGame(opts.string('game') ?? '');
      if (!game) throw new UserError('Pick one of the listed games.');
      if (table?.game.id === game.id) return ephemeral(`This channel is already playing ${game.name}.`);
      const earlier = (await previousCampaigns(env.DB, channelId(interaction), interaction.guild_id ?? null)).find(
        (p) => p.game === game.id,
      );
      const current = table ? await countCharacters(env.DB, table.campaign.id) : 0;
      // Nothing to lose and nothing to go back to: just start.
      if (!current && !earlier) return startNew(interaction, env, game, table);
      return confirmSet(game, table, current, earlier);
    }

    if (opts.subcommand === 'load') {
      const earlier = await previousCampaigns(env.DB, channelId(interaction), interaction.guild_id ?? null);
      if (!earlier.length) {
        return ephemeral(
          "This channel has no earlier campaigns with characters to go back to. Campaigns are kept when you switch games, so they'll show up here.",
        );
      }
      const expected = String(table?.campaign.id ?? '');
      return reply(
        {
          title: 'Go back to an earlier campaign',
          description: [
            table
              ? `This channel plays **${table.game.name}** now. It's kept too: you can come back to it the same way.`
              : "This channel isn't playing a game now.",
            'Choosing a campaign switches the channel to it, with its characters.',
          ].join('\n'),
        },
        {
          private: true,
          components: [
            {
              type: ComponentType.ActionRow,
              components: [
                {
                  type: ComponentType.StringSelect,
                  custom_id: customId('game', 'pick', expected),
                  placeholder: 'Choose a campaign…',
                  options: earlier.map((p) => ({
                    label: `${getGame(p.game)?.name ?? p.game}: ${p.characters.join(', ')}`.slice(0, 100),
                    value: String(p.id),
                    description: p.left_at
                      ? `Last played here ${new Date(p.left_at * 1000).toISOString().slice(0, 10)}`
                      : 'An earlier campaign in this server',
                  })),
                },
              ],
            },
          ],
        },
      );
    }

    if (opts.subcommand === 'option') {
      if (!table) throw new UserError("This channel isn't playing a game yet. Pick one with `/game set`.");
      const rule = gameOptions(table.game).find((o) => o.id === opts.string('rule'));
      if (!rule) throw new UserError(`${table.game.name} has no optional rules to switch.`);
      const on = opts.boolean('on') ?? false;
      await updateCampaignState(env.DB, table.campaign.id, (st) => ({
        state: { ...st, options: { ...st.options, [rule.id]: on } },
        result: null,
      }));
      return reply({ description: `**${rule.label}** is now ${on ? 'on' : 'off'} for this campaign.` });
    }

    // info
    if (!table) {
      return ephemeral(
        `This channel isn't playing a game yet. Pick one with \`/game set\`. Available: ${allGames.map((g) => g.name).join(', ')}.`,
      );
    }
    const { game, campaign } = table;
    const categories = game.categories.map((c) => {
      const n = game.moves.filter((m) => m.category === c.id).length;
      return `• ${c.name} (${n})`;
    });
    return reply(
      {
        title: game.name,
        description: [
          `**Characters in this campaign:** ${await countCharacters(env.DB, campaign.id)}`,
          ...(await linkedChannels(env.DB, campaign.id)),
          ...(await tableState(game, env.DB, campaign.id)),
          '',
          '**Moves** (look them up with `/move`):',
          ...categories,
        ].join('\n'),
        ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
        ...(game.credits ? { footer: { text: game.credits } } : {}),
      },
      { private: true },
    );
  },

  /**
   * The confirmation's buttons and /game load's menu. The payload ends with the campaign id the
   * channel played when they were shown, so a stale one can't switch away from a newer campaign.
   *   new:<game>|<expected>    start a new campaign      load:<campaign>|<expected>   go back to one
   *   pick:<expected>          /game load's menu          cancel:
   */
  async button({ interaction, env, action, payload, effects }) {
    if (action === 'cancel') return updateNote('Cancelled. Nothing changed.');
    const [first = '', second = ''] = payload.split('|');
    const expected = action === 'pick' ? first : second;
    const table = await findTable(interaction, env);
    if (String(table?.campaign.id ?? '') !== expected) {
      return updateNote("This channel's game has changed since. Run the command again.");
    }
    let done: APIInteractionResponse;
    if (action === 'new') {
      const game = getGame(first);
      if (!game) throw new UserError('That game is no longer available.');
      done = await startNew(interaction, env, game, table);
    } else {
      const wanted = Number(action === 'pick' && 'values' in interaction.data ? interaction.data.values[0] : first);
      const earlier = await previousCampaigns(env.DB, channelId(interaction), interaction.guild_id ?? null, 1000);
      const campaign = earlier.find((p) => p.id === wanted);
      if (!campaign) throw new UserError("That campaign isn't available to this channel.");
      await linkChannel(env.DB, channelId(interaction), campaign.id);
      const game = getGame(campaign.game)!;
      done = reply({
        title: `Back to ${game.name}`,
        description: [
          `This channel plays its earlier ${game.name} campaign again, with ${campaign.characters.join(', ')}.`,
          ...(table ? ['', `The ${table.game.name} campaign is kept: \`/game load\` brings it back.`] : []),
        ].join('\n'),
        ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
      });
    }
    // Tell the table; the private message that asked just says it's done.
    if (done.type === InteractionResponseType.ChannelMessageWithSource && done.data) effects.followUp(done.data);
    return updateNote('Done.');
  },

  async autocomplete({ interaction, env }) {
    const table = await findTable(interaction, env);
    return table ? gameOptions(table.game).map((o) => ({ name: o.label, value: o.id })) : [];
  },
};

/** Starts a new campaign of `game` in this channel and announces it. */
async function startNew(interaction: APIInteraction, env: AppEnv, game: Game, table: Table | null) {
  const left = table ? await countCharacters(env.DB, table.campaign.id) : 0;
  await startCampaign(env.DB, channelId(interaction), interaction.guild_id ?? null, game.id);
  const lines = [
    'Everyone playing:',
    '1. Create your character with `/character new`.',
    `2. Set your stats with \`/stat set\`, for example \`${statExample(game)}\`.`,
    '3. Look up and roll moves with `/move`.',
  ];
  if (table && left > 0) {
    lines.push(
      '',
      `The previous ${table.game.name} campaign and its ${plural(left, 'character')} are kept: \`/game load\` brings them back.`,
    );
  }
  return reply({
    title: `Now playing ${game.name}`,
    description: lines.join('\n'),
    ...(game.icon ? { thumbnail: { url: game.icon } } : {}),
  });
}

/** /game set when it would replace a campaign with characters, or the channel played this game before: ask first. */
function confirmSet(game: Game, table: Table | null, current: number, earlier: PreviousCampaign | undefined) {
  const expected = String(table?.campaign.id ?? '');
  const lines: string[] = [];
  if (table && current) {
    lines.push(
      `This channel is playing **${table.game.name}** (${plural(current, 'character')}). Switching keeps that campaign; \`/game load\` brings it back.`,
    );
  }
  if (earlier) {
    lines.push(
      '',
      `This channel has played **${game.name}** before, with ${earlier.characters.join(', ')}. Continue that campaign, or start a new one?`,
    );
  }
  const button = (
    label: string,
    id: string,
    style: ButtonStyle.Primary | ButtonStyle.Secondary,
  ): APIButtonComponent => ({
    type: ComponentType.Button,
    style,
    label: label.slice(0, 80),
    custom_id: id,
  });
  return reply(
    { title: `Switch this channel to ${game.name}?`, description: lines.join('\n').trim() },
    {
      private: true,
      components: [
        {
          type: ComponentType.ActionRow,
          components: [
            ...(earlier
              ? [
                  button(
                    `Continue that campaign`,
                    customId('game', 'load', `${earlier.id}|${expected}`),
                    ButtonStyle.Primary,
                  ),
                ]
              : []),
            button(
              earlier ? 'Start a new campaign' : `Switch to ${game.name}`,
              customId('game', 'new', `${game.id}|${expected}`),
              earlier ? ButtonStyle.Secondary : ButtonStyle.Primary,
            ),
            button('Cancel', customId('game', 'cancel'), ButtonStyle.Secondary),
          ],
        },
      ],
    },
  );
}

/** Replaces the private question with a short note (and drops its buttons). */
function updateNote(content: string): APIInteractionResponse {
  return { type: InteractionResponseType.UpdateMessage, data: { content, embeds: [], components: [] } };
}

/** Optional rules a campaign can switch, e.g. Masks "Potential on a miss". */
export function gameOptions(game: Game): { id: string; label: string }[] {
  return game.on_miss?.optional ? [{ id: 'on_miss', label: game.on_miss.label }] : [];
}

/** Whether the game's on-miss marking applies in this campaign. */
export function onMissActive(game: Game, options: Record<string, boolean>): boolean {
  return !!game.on_miss && (!game.on_miss.optional || !!options.on_miss);
}

async function tableState(game: Game, db: D1Database, campaignId: number): Promise<string[]> {
  const state = await getCampaignState(db, campaignId);
  const scope = campaignScope(game);
  const stats = game.campaign_stats.map((s) => `**${s.label} (shared):** ${formatStat(scope, s, state.stats)}`);
  const options = gameOptions(game).map(
    (o) => `**${o.label}:** ${state.options[o.id] ? 'on' : 'off'} (\`/game option\`)`,
  );
  return [...stats, ...options];
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

async function linkedChannels(db: D1Database, campaignId: number): Promise<string[]> {
  const channels = await channelsOf(db, campaignId);
  return channels.length > 1 ? [`**Channels:** ${channels.map((c) => `<#${c}>`).join(', ')}`] : [];
}
