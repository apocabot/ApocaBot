import {
  ApplicationCommandType,
  InteractionResponseType,
  InteractionType,
  type APIInteraction,
  type APIInteractionResponse,
} from 'discord-api-types/v10';
import { commandsByName } from './commands/index.js';
import { ephemeral } from './discord/util.js';
import { verifyDiscordRequest } from './discord/verify.js';

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/') return new Response('ApocaBot is running.\n');
    if (request.method !== 'POST' || pathname !== '/interactions') return new Response('Not found\n', { status: 404 });

    const body = await verifyDiscordRequest(request, env.DISCORD_PUBLIC_KEY);
    if (body === null) return new Response('Invalid request signature\n', { status: 401 });

    const interaction = JSON.parse(body) as APIInteraction;
    return Response.json(await handleInteraction(interaction, env));
  },
} satisfies ExportedHandler<Env>;

export async function handleInteraction(interaction: APIInteraction, env: Env): Promise<APIInteractionResponse> {
  if (interaction.type === InteractionType.Ping) return { type: InteractionResponseType.Pong };

  if (
    interaction.type === InteractionType.ApplicationCommand &&
    interaction.data.type === ApplicationCommandType.ChatInput
  ) {
    const command = commandsByName.get(interaction.data.name);
    if (!command) return ephemeral(`I don't know the command \`/${interaction.data.name}\` yet.`);
    try {
      return await command.execute({ interaction: { ...interaction, data: interaction.data }, env });
    } catch (e) {
      console.error(`/${interaction.data.name} failed`, e);
      return ephemeral('Something went wrong running that command. It has been logged.');
    }
  }

  return ephemeral("I can't handle that kind of interaction yet.");
}
