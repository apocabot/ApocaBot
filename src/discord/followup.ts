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

/** Waits before each try, in ms: Discord may not have processed our response yet (it answers 404). */
const BACKOFF = [300, 500, 1000, 2000, 3000, 4000];

/**
 * POST the follow-up. Retries a 404 (sent before Discord processed our response), 5xx, and 429
 * (after Discord's retry_after), for about 10 seconds; waitUntil allows 30. If it still fails,
 * tries to tell the player privately, because the sheet has already updated as if it worked.
 */
async function sendFollowUp(interaction: APIInteraction, data: APIInteractionResponseCallbackData): Promise<void> {
  const url = `${API}/webhooks/${interaction.application_id}/${interaction.token}`;
  const post = (body: unknown) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let wait = BACKOFF[0]!;
  for (let attempt = 0; attempt < BACKOFF.length; attempt++) {
    await new Promise((r) => setTimeout(r, wait));
    const res = await post(data);
    if (res.ok) return;
    wait = BACKOFF[attempt + 1] ?? 0;
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
      wait = Math.max(wait, Math.ceil((body.retry_after ?? 1) * 1000));
    } else if (res.status !== 404 && res.status < 500) {
      console.error(`follow-up failed: ${res.status} ${await res.text()}`);
      break;
    }
  }
  console.error('follow-up not delivered');
  await post({
    content: "I couldn't post that to the channel (Discord didn't accept it in time). Please try again.",
    flags: 64,
  }).catch(() => undefined);
}
