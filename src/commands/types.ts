import type {
  APIApplicationCommandAutocompleteInteraction,
  APIApplicationCommandOptionChoice,
  APIChatInputApplicationCommandInteraction,
  APIInteractionResponse,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord-api-types/v10';
import type { AppEnv } from '../env.js';

export interface CommandContext {
  interaction: APIChatInputApplicationCommandInteraction;
  env: AppEnv;
}

export interface AutocompleteContext {
  interaction: APIApplicationCommandAutocompleteInteraction;
  env: AppEnv;
}

export interface Command {
  /** Sent to Discord by scripts/register-commands.ts. */
  definition: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(ctx: CommandContext): APIInteractionResponse | Promise<APIInteractionResponse>;
  /** Suggestions for options declared with `autocomplete: true`. At most 25. */
  autocomplete?(ctx: AutocompleteContext): Promise<APIApplicationCommandOptionChoice[]>;
}
