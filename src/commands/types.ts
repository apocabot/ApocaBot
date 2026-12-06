import type {
  APIChatInputApplicationCommandInteraction,
  APIInteractionResponse,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord-api-types/v10';

export interface CommandContext {
  interaction: APIChatInputApplicationCommandInteraction;
  env: Env;
}

export interface Command {
  /** Sent to Discord by scripts/register-commands.ts. */
  definition: RESTPostAPIChatInputApplicationCommandsJSONBody;
  execute(ctx: CommandContext): APIInteractionResponse | Promise<APIInteractionResponse>;
}
