import {
  ApplicationCommandOptionType,
  InteractionResponseType,
  MessageFlags,
  type APIChatInputApplicationCommandInteraction,
  type APIEmbed,
  type APIInteraction,
  type APIInteractionResponseChannelMessageWithSource,
} from 'discord-api-types/v10';

export const EMBED_COLOR = 0x1f1f1f;

export function reply(embed: APIEmbed): APIInteractionResponseChannelMessageWithSource {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { embeds: [{ color: EMBED_COLOR, ...embed }], allowed_mentions: { parse: [] } },
  };
}

/** A reply only the invoking user can see. */
export function ephemeral(content: string): APIInteractionResponseChannelMessageWithSource {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { content, flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
  };
}

export function displayName(interaction: APIInteraction): string {
  const user = interaction.member?.user ?? interaction.user;
  return interaction.member?.nick ?? user?.global_name ?? user?.username ?? 'Someone';
}

export function stringOption(interaction: APIChatInputApplicationCommandInteraction, name: string): string | undefined {
  const option = interaction.data.options?.find((o) => o.name === name);
  return option?.type === ApplicationCommandOptionType.String ? option.value : undefined;
}
