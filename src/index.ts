import {
  ApplicationCommandType,
  InteractionResponseType,
  InteractionType,
  type APIApplicationCommandOptionChoice,
  type APIInteraction,
  type APIInteractionResponse,
} from 'discord-api-types/v10';
import { commandsByName } from './commands/index.js';
import { ephemeral } from './discord/util.js';
import { verifyDiscordRequest } from './discord/verify.js';
import { requireBindings, type AppEnv } from './env.js';
import { UserError } from './errors.js';

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/') return new Response('ApocaBot is running.\n');
    if (request.method !== 'POST' || pathname !== '/interactions') return new Response('Not found\n', { status: 404 });

    const body = await verifyDiscordRequest(request, env.DISCORD_PUBLIC_KEY);
    if (body === null) return new Response('Invalid request signature\n', { status: 401 });

    const interaction = JSON.parse(body) as APIInteraction;
    return Response.json(await handleInteraction(interaction, requireBindings(env)));
  },
} satisfies ExportedHandler<Env>;

export async function handleInteraction(interaction: APIInteraction, env: AppEnv): Promise<APIInteractionResponse> {
  if (interaction.type === InteractionType.Ping) return { type: InteractionResponseType.Pong };

  if (interaction.type === InteractionType.ApplicationCommandAutocomplete) {
    const command = commandsByName.get(interaction.data.name);
    let choices: APIApplicationCommandOptionChoice[] = [];
    try {
      choices = (await command?.autocomplete?.({ interaction, env })) ?? [];
    } catch (e) {
      console.error(`/${interaction.data.name} autocomplete failed`, e);
    }
    return {
      type: InteractionResponseType.ApplicationCommandAutocompleteResult,
      data: { choices: choices.slice(0, 25) },
    };
  }

  if (
    interaction.type === InteractionType.ApplicationCommand &&
    interaction.data.type === ApplicationCommandType.ChatInput
  ) {
    const command = commandsByName.get(interaction.data.name);
    if (!command) return ephemeral(`I don't know the command \`/${interaction.data.name}\` yet.`);
    try {
      return await command.execute({ interaction: { ...interaction, data: interaction.data }, env });
    } catch (e) {
      if (e instanceof UserError) return ephemeral(e.message);
      console.error(`/${interaction.data.name} failed`, e);
      return ephemeral('Something went wrong running that command. It has been logged.');
    }
  }

  return ephemeral("I can't handle that kind of interaction yet.");
}
