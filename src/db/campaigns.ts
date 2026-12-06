import { ConcurrentUpdateError } from './characters.js';
import type { StatValues } from '../engine/sheet.js';

export interface Campaign {
  id: number;
  guild_id: string | null;
  game: string;
}

/** The campaign this channel is playing, or null. Fills in guild_id for campaigns migrated from v1. */
export async function campaignForChannel(
  db: D1Database,
  channelId: string,
  guildId: string | undefined,
): Promise<Campaign | null> {
  const campaign = await db
    .prepare(
      `SELECT c.id, c.guild_id, c.game FROM campaign_channels cc
       JOIN campaigns c ON c.id = cc.campaign_id WHERE cc.channel_id = ?`,
    )
    .bind(channelId)
    .first<Campaign>();
  if (campaign && campaign.guild_id === null && guildId) {
    await db
      .prepare('UPDATE campaigns SET guild_id = ? WHERE id = ? AND guild_id IS NULL')
      .bind(guildId, campaign.id)
      .run();
    campaign.guild_id = guildId;
  }
  return campaign;
}

export async function countCharacters(db: D1Database, campaignId: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM characters WHERE campaign_id = ?')
    .bind(campaignId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Start a new campaign for this channel. The channel's previous campaign (if any) is left intact,
 * so its characters aren't lost; it just isn't reachable from this channel any more.
 */
export async function startCampaign(
  db: D1Database,
  channelId: string,
  guildId: string | null,
  game: string,
): Promise<Campaign> {
  const [inserted] = await db.batch<Campaign>([
    db.prepare('INSERT INTO campaigns (guild_id, game) VALUES (?, ?) RETURNING id, guild_id, game').bind(guildId, game),
    db
      .prepare(
        `INSERT INTO campaign_channels (channel_id, campaign_id) VALUES (?, last_insert_rowid())
         ON CONFLICT (channel_id) DO UPDATE SET campaign_id = excluded.campaign_id`,
      )
      .bind(channelId),
  ]);
  return inserted!.results[0]!;
}

export async function getCampaign(db: D1Database, id: number): Promise<Campaign | null> {
  return db.prepare('SELECT id, guild_id, game FROM campaigns WHERE id = ?').bind(id).first<Campaign>();
}

/** Points this channel at an existing campaign (replacing whatever it played before). */
export async function linkChannel(db: D1Database, channelId: string, campaignId: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO campaign_channels (channel_id, campaign_id) VALUES (?, ?)
       ON CONFLICT (channel_id) DO UPDATE SET campaign_id = excluded.campaign_id`,
    )
    .bind(channelId, campaignId)
    .run();
}

/** Detaches the channel from its campaign. The campaign and its characters are kept. */
export async function unlinkChannel(db: D1Database, channelId: string): Promise<void> {
  await db.prepare('DELETE FROM campaign_channels WHERE channel_id = ?').bind(channelId).run();
}

export async function channelsOf(db: D1Database, campaignId: number): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT channel_id FROM campaign_channels WHERE campaign_id = ? ORDER BY channel_id')
    .bind(campaignId)
    .all<{ channel_id: string }>();
  return results.map((r) => r.channel_id);
}

/** Campaign-wide state: shared stats (Masks Team) and table options (e.g. mark XP on a miss). */
export interface CampaignState {
  stats: StatValues;
  options: Record<string, boolean>;
}

export async function getCampaignState(
  db: D1Database,
  campaignId: number,
): Promise<CampaignState & { version: number }> {
  const row = await db
    .prepare('SELECT state, version FROM campaigns WHERE id = ?')
    .bind(campaignId)
    .first<{ state: string; version: number }>();
  const parsed = JSON.parse(row?.state ?? '{}') as Partial<CampaignState>;
  return { stats: parsed.stats ?? {}, options: parsed.options ?? {}, version: row?.version ?? 0 };
}

/** Read-modify-write campaign state with optimistic concurrency (like updateCharacter). */
export async function updateCampaignState<T>(
  db: D1Database,
  campaignId: number,
  change: (s: CampaignState) => { state: CampaignState; result: T },
): Promise<{ before: CampaignState; after: CampaignState; result: T }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { version, ...before } = await getCampaignState(db, campaignId);
    const { state, result } = change(before);
    const { meta } = await db
      .prepare(
        'UPDATE campaigns SET state = ?, version = version + 1, updated_at = unixepoch() WHERE id = ? AND version = ?',
      )
      .bind(JSON.stringify(state), campaignId, version)
      .run();
    if (meta.changes) return { before, after: state, result };
  }
  throw new ConcurrentUpdateError();
}
