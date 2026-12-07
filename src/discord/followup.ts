/**
 * Follow-up messages: extra messages sent after the interaction response, with the interaction's
 * own token (no bot token needed). The sheet uses them to update itself in place (the response)
 * and post a roll for the table (the follow-up) from one click.
 */
import type { APIInteraction, APIInteractionResponseCallbackData } from 'discord-api-types/v10';

export interface Effects {
  /** Send a message after the response has gone out. */
  followUp(data: APIInteractionResponseCallbackData): void;
}

/** For callers with nowhere to send follow-ups (e.g. scripts). */
export const noEffects: Effects = {
  followUp: () => console.warn('follow-up dropped: no Effects given'),
};

/** Effects that send follow-ups in the background of a Worker request. */
export function workerEffects(interaction: APIInteraction, ctx: ExecutionContext): Effects {
  return { followUp: (data) => ctx.waitUntil(sendFollowUp(interaction, data)) };
}

const API = 'https://discord.com/api/v10';

/**
 * POST the follow-up. It can arrive before Discord has processed our response, which Discord
 * answers with 404 (unknown interaction), so retry briefly.
 */
async function sendFollowUp(interaction: APIInteraction, data: APIInteractionResponseCallbackData): Promise<void> {
  const url = `${API}/webhooks/${interaction.application_id}/${interaction.token}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 250 * attempt));
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (res.ok) return;
    if (res.status !== 404 && res.status < 500) {
      console.error(`follow-up failed: ${res.status} ${await res.text()}`);
      return;
    }
  }
  console.error('follow-up failed after retries');
}
