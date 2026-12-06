import {
  ApplicationCommandOptionType,
  type APIApplicationCommandInteractionDataOption,
  type APIInteraction,
} from 'discord-api-types/v10';

export interface ParsedOptions {
  subcommand: string | undefined;
  /** For autocomplete: the option the user is typing in. */
  focused: string | undefined;
  string(name: string): string | undefined;
  boolean(name: string): boolean | undefined;
  /** User options carry the user's id. */
  user(name: string): string | undefined;
}

/** Flattens a command's options, stepping into a subcommand if there is one. */
export function parseOptions(
  options: readonly APIApplicationCommandInteractionDataOption[] | undefined,
): ParsedOptions {
  let list = options ?? [];
  let subcommand: string | undefined;
  const sub = list.find((o) => o.type === ApplicationCommandOptionType.Subcommand);
  if (sub && sub.type === ApplicationCommandOptionType.Subcommand) {
    subcommand = sub.name;
    list = sub.options ?? [];
  }
  const values = new Map<string, unknown>();
  let focused: string | undefined;
  for (const o of list) {
    if ('value' in o) values.set(o.name, o.value);
    if ('focused' in o && o.focused) focused = o.name;
  }
  return {
    subcommand,
    focused,
    string: (n) => (typeof values.get(n) === 'string' ? (values.get(n) as string) : undefined),
    boolean: (n) => (typeof values.get(n) === 'boolean' ? (values.get(n) as boolean) : undefined),
    user: (n) => (typeof values.get(n) === 'string' ? (values.get(n) as string) : undefined),
  };
}

export function userId(interaction: APIInteraction): string {
  const id = interaction.member?.user.id ?? interaction.user?.id;
  if (!id) throw new Error('Interaction has no user');
  return id;
}

export function channelId(interaction: APIInteraction): string {
  const id = interaction.channel?.id ?? interaction.channel_id;
  if (!id) throw new Error('Interaction has no channel');
  return id;
}
