import type {
  APIApplicationCommandAutocompleteInteraction,
  APIApplicationCommandOptionChoice,
  APIChatInputApplicationCommandInteraction,
  APIInteractionResponse,
  APIMessageComponentInteraction,
  APIModalSubmitInteraction,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord-api-types/v10';
import type { Effects } from '../discord/followup.js';
import type { AppEnv } from '../env.js';

export interface CommandContext {
  interaction: APIChatInputApplicationCommandInteraction;
  env: AppEnv;
}

export interface AutocompleteContext {
  interaction: APIApplicationCommandAutocompleteInteraction;
  env: AppEnv;
}

/** A button click or modal submission, routed by the "<command>:<action>:<payload>" custom_id. */
export interface ComponentContext<I> {
  interaction: I;
  env: AppEnv;
  action: string;
  payload: string;
  /** Follow-up messages, e.g. a roll posted while the sheet updates in place. */
  effects: Effects;
}

type Response = APIInteractionResponse | Promise<APIInteractionResponse>;

export interface Command {
  /** Sent to Discord by scripts/register-commands.ts. */
  definition: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(ctx: CommandContext): Response;
  /** Suggestions for options declared with `autocomplete: true`. At most 25. */
  autocomplete?(ctx: AutocompleteContext): Promise<APIApplicationCommandOptionChoice[]>;
  /** Button clicks and select menu choices on messages this command sent. */
  button?(ctx: ComponentContext<APIMessageComponentInteraction>): Response;
  /** Submissions of modals this command opened. */
  modal?(ctx: ComponentContext<APIModalSubmitInteraction>): Response;
}
