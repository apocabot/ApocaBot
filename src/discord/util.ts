import {
  InteractionResponseType,
  MessageFlags,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
  type APIEmbed,
  type APIInteraction,
  type APIInteractionResponseChannelMessageWithSource,
} from 'discord-api-types/v10';

export const EMBED_COLOR = 0x1f1f1f;

const LIMITS = { title: 256, description: 4096, author: 256, footer: 2048, content: 2000 };

export function reply(
  embed: APIEmbed,
  {
    private: isPrivate = false,
    components,
  }: { private?: boolean; components?: APIActionRowComponent<APIComponentInMessageActionRow>[] } = {},
): APIInteractionResponseChannelMessageWithSource {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: {
      embeds: [{ color: EMBED_COLOR, ...clipEmbed(embed) }],
      allowed_mentions: { parse: [] },
      ...(isPrivate ? { flags: MessageFlags.Ephemeral } : {}),
      ...(components?.length ? { components } : {}),
    },
  };
}

/** A plain-text reply only the invoking user can see. */
export function ephemeral(content: string): APIInteractionResponseChannelMessageWithSource {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { content: clip(content, LIMITS.content), flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
  };
}

export function displayName(interaction: APIInteraction): string {
  const user = interaction.member?.user ?? interaction.user;
  return interaction.member?.nick ?? user?.global_name ?? user?.username ?? 'Someone';
}

function clipEmbed(e: APIEmbed): APIEmbed {
  return {
    ...e,
    ...(e.title ? { title: clip(e.title, LIMITS.title) } : {}),
    ...(e.description ? { description: clip(e.description, LIMITS.description) } : {}),
    ...(e.author ? { author: { ...e.author, name: clip(e.author.name, LIMITS.author) } } : {}),
    ...(e.footer ? { footer: { ...e.footer, text: clip(e.footer.text, LIMITS.footer) } } : {}),
  };
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}
