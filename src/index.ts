import {
  ApplicationCommandType,
  InteractionResponseType,
  InteractionType,
  type APIApplicationCommandOptionChoice,
  type APIInteraction,
  type APIInteractionResponse,
} from 'discord-api-types/v10';
import { commandsByName } from './commands/index.js';
import { parseCustomId } from './discord/components.js';
import { ephemeral } from './discord/util.js';
import { noEffects, workerEffects, type Effects } from './discord/followup.js';
import { verifyDiscordRequest } from './discord/verify.js';
import { requireBindings, type AppEnv } from './env.js';
import { UserError } from './errors.js';

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/') return new Response('ApocaBot is running.\n');
    if (request.method !== 'POST' || pathname !== '/interactions') return new Response('Not found\n', { status: 404 });

    const body = await verifyDiscordRequest(request, env.DISCORD_PUBLIC_KEY);
    if (body === null) return new Response('Invalid request signature\n', { status: 401 });

    const interaction = JSON.parse(body) as APIInteraction;
    return Response.json(await handleInteraction(interaction, requireBindings(env), workerEffects(interaction, ctx)));
  },
} satisfies ExportedHandler<Env>;

export async function handleInteraction(
  interaction: APIInteraction,
  env: AppEnv,
  effects: Effects = noEffects,
): Promise<APIInteractionResponse> {
  switch (interaction.type) {
    case InteractionType.Ping:
      return { type: InteractionResponseType.Pong };

    case InteractionType.ApplicationCommandAutocomplete: {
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

    case InteractionType.ApplicationCommand: {
      const data = interaction.data;
      if (data.type !== ApplicationCommandType.ChatInput) break;
      const chatInput = { ...interaction, data };
      const command = commandsByName.get(data.name);
      if (!command) return ephemeral(`I don't know the command \`/${data.name}\` yet.`);
      return guard(`/${data.name}`, () => command.execute({ interaction: chatInput, env }));
    }

    case InteractionType.MessageComponent:
    case InteractionType.ModalSubmit: {
      const { command: name, action, payload } = parseCustomId(interaction.data.custom_id);
      const command = commandsByName.get(name);
      const label = `${name}:${action}`;
      if (interaction.type === InteractionType.MessageComponent && command?.button) {
        return guard(label, () => command.button!({ interaction, env, action, payload, effects }));
      }
      if (interaction.type === InteractionType.ModalSubmit && command?.modal) {
        return guard(label, () => command.modal!({ interaction, env, action, payload, effects }));
      }
      return ephemeral('That button or form is no longer supported.');
    }
  }
  return ephemeral("I can't handle that kind of interaction yet.");
}

/** Runs a handler, turning UserErrors into private replies and logging anything else. */
async function guard(
  label: string,
  run: () => APIInteractionResponse | Promise<APIInteractionResponse>,
): Promise<APIInteractionResponse> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof UserError) return ephemeral(e.message);
    console.error(`${label} failed`, e);
    return ephemeral('Something went wrong running that command. It has been logged.');
  }
}
