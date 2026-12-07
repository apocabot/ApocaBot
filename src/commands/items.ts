/** /gear and /notes: the same ordered-list commands over two kinds of character item. */
import {
  ApplicationCommandOptionType,
  ApplicationIntegrationType,
  InteractionContextType,
  type APIApplicationCommandBasicOption,
} from 'discord-api-types/v10';
import {
  addItem,
  clearItems,
  editItem,
  listItems,
  moveItem,
  removeItem,
  type Item,
  type ItemKind,
} from '../db/items.js';
import { parseOptions } from '../discord/options.js';
import { ephemeral, reply } from '../discord/util.js';
import { UserError } from '../errors.js';
import { requireMyCharacter, requireTable } from './context.js';
import type { Command } from './types.js';

interface ListConfig {
  name: string;
  kind: ItemKind;
  /** "item" / "note": used in messages. */
  noun: string;
  /** "Gear" / "Notes": list heading. */
  title: string;
  example: string;
  /** Replies only the player sees (notes may hold secrets); `list share:True` still posts them. */
  private?: boolean;
}

const number = (name: string, description: string): APIApplicationCommandBasicOption => ({
  type: ApplicationCommandOptionType.Integer,
  name,
  description,
  required: true,
  min_value: 1,
});

const text = (description: string): APIApplicationCommandBasicOption => ({
  type: ApplicationCommandOptionType.String,
  name: 'text',
  description,
  required: true,
  max_length: 300,
});

/** "an item", "a note". */
const article = (noun: string) => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;

export function renderItems(items: Item[]): string {
  return items.map((i) => `${i.position}. ${i.text}`).join('\n');
}

function makeListCommand(cfg: ListConfig): Command {
  const sub = ApplicationCommandOptionType.Subcommand;
  return {
    definition: {
      name: cfg.name,
      description: `Your character's ${cfg.title.toLowerCase()}`,
      options: [
        {
          type: sub,
          name: 'list',
          description: `Show your ${cfg.title.toLowerCase()}`,
          options: [
            {
              type: ApplicationCommandOptionType.Boolean,
              name: 'share',
              description: 'Post it for the whole channel (default: only you see it)',
            },
          ],
        },
        { type: sub, name: 'add', description: `Add ${article(cfg.noun)}`, options: [text(`e.g. ${cfg.example}`)] },
        {
          type: sub,
          name: 'remove',
          description: `Remove ${article(cfg.noun)} by its number`,
          options: [number('number', `The ${cfg.noun}'s number in the list`)],
        },
        {
          type: sub,
          name: 'edit',
          description: `Rewrite ${article(cfg.noun)}`,
          options: [number('number', `The ${cfg.noun}'s number in the list`), text('The new text')],
        },
        {
          type: sub,
          name: 'move',
          description: `Move ${article(cfg.noun)} to another position`,
          options: [number('from', 'Its current number'), number('to', 'Its new number')],
        },
        {
          type: sub,
          name: 'clear',
          description: `Remove all your ${cfg.title.toLowerCase()}`,
          options: [
            {
              type: ApplicationCommandOptionType.Boolean,
              name: 'confirm',
              description: 'Set to True to really remove everything',
              required: true,
            },
          ],
        },
      ],
      integration_types: [ApplicationIntegrationType.GuildInstall],
      contexts: [InteractionContextType.Guild],
    },

    async execute({ interaction, env }) {
      const opts = parseOptions(interaction.data.options);
      const table = await requireTable(interaction, env);
      const character = await requireMyCharacter(interaction, env, table);
      const db = env.DB;
      const say = (description: string) =>
        reply({ author: { name: character.name }, description }, { private: !!cfg.private });
      const num = (n: string) => opts.integer(n) ?? 0;
      const value = () => {
        const t = (opts.string('text') ?? '').trim();
        if (!t) throw new UserError(`Write something for the ${cfg.noun}.`);
        return t;
      };

      switch (opts.subcommand) {
        case 'add': {
          const item = await addItem(db, character.id, cfg.kind, value());
          return say(`Added ${cfg.noun} ${item.position}: ${item.text}`);
        }
        case 'remove': {
          const item = await removeItem(db, character.id, cfg.kind, num('number'));
          return say(`Removed ${cfg.noun} ${item.position}: ${item.text}`);
        }
        case 'edit': {
          const item = await editItem(db, character.id, cfg.kind, num('number'), value());
          return say(`Changed ${cfg.noun} ${item.position} to: ${item.text}`);
        }
        case 'move': {
          await moveItem(db, character.id, cfg.kind, num('from'), num('to'));
          return say(renderItems(await listItems(db, character.id, cfg.kind)));
        }
        case 'clear': {
          if (!opts.boolean('confirm'))
            return ephemeral(`Nothing removed. Set \`confirm\` to True to clear your ${cfg.title.toLowerCase()}.`);
          const n = await clearItems(db, character.id, cfg.kind);
          return say(`Removed all ${cfg.title.toLowerCase()} (${n}).`);
        }
        default: {
          const items = await listItems(db, character.id, cfg.kind);
          if (!items.length)
            return ephemeral(
              `${character.name} has no ${cfg.title.toLowerCase()} yet. Add some with \`/${cfg.name} add\`.`,
            );
          return reply(
            { author: { name: character.name }, title: cfg.title, description: renderItems(items) },
            { private: !opts.boolean('share') },
          );
        }
      }
    },
  };
}

export const gearCommand = makeListCommand({
  name: 'gear',
  kind: 'gear',
  noun: 'item',
  title: 'Gear',
  example: 'Rope (50 ft)',
});

export const notesCommand = makeListCommand({
  name: 'notes',
  kind: 'note',
  noun: 'note',
  title: 'Notes',
  example: 'Keeler is a suspect',
  private: true,
});
