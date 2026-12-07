import { ConcurrentUpdateError } from './characters.js';
import type { StatValues } from '../engine/sheet.js';
import { plainName } from '../engine/text.js';

export interface Campaign {
  id: number;
  guild_id: string | null;
  game: string;
  /** Who runs it, set with /game gm (a record only: it grants nothing). */
  gm_user_id: string | null;
}

/** The campaign this channel is playing, or null. Fills in guild_id for campaigns migrated from v1. */
export async function campaignForChannel(
  db: D1Database,
  channelId: string,
  guildId: string | undefined,
): Promise<Campaign | null> {
  const campaign = await db
    .prepare(
      `SELECT c.id, c.guild_id, c.game, c.gm_user_id FROM campaign_channels cc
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

/** Statements that remember the channel's current campaign in channel_history before it changes. */
function rememberCurrent(db: D1Database, channelId: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO channel_history (channel_id, campaign_id, left_at)
       SELECT channel_id, campaign_id, unixepoch() FROM campaign_channels WHERE channel_id = ?
       ON CONFLICT (channel_id, campaign_id) DO UPDATE SET left_at = excluded.left_at`,
    )
    .bind(channelId);
}

/** The campaign now played here is current, not history. */
function forgetCurrent(db: D1Database, channelId: string): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM channel_history WHERE channel_id = ?1
       AND campaign_id = (SELECT campaign_id FROM campaign_channels WHERE channel_id = ?1)`,
    )
    .bind(channelId);
}

/**
 * Start a new campaign for this channel. The channel's previous campaign (if any) is kept, with
 * its characters, and remembered in channel_history so /game load can bring it back.
 */
export async function startCampaign(
  db: D1Database,
  channelId: string,
  guildId: string | null,
  game: string,
): Promise<Campaign> {
  const [, inserted] = await db.batch<Campaign>([
    rememberCurrent(db, channelId),
    db
      .prepare('INSERT INTO campaigns (guild_id, game) VALUES (?, ?) RETURNING id, guild_id, game, gm_user_id')
      .bind(guildId, game),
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
  return db.prepare('SELECT id, guild_id, game, gm_user_id FROM campaigns WHERE id = ?').bind(id).first<Campaign>();
}

/** Records who runs the campaign, or clears it with null. */
export async function setGm(db: D1Database, campaignId: number, gmUserId: string | null): Promise<void> {
  await db
    .prepare('UPDATE campaigns SET gm_user_id = ?, updated_at = unixepoch() WHERE id = ?')
    .bind(gmUserId, campaignId)
    .run();
}

/** Points this channel at an existing campaign, remembering the one it played before. */
export async function linkChannel(db: D1Database, channelId: string, campaignId: number): Promise<void> {
  await db.batch([
    rememberCurrent(db, channelId),
    db
      .prepare(
        `INSERT INTO campaign_channels (channel_id, campaign_id) VALUES (?, ?)
         ON CONFLICT (channel_id) DO UPDATE SET campaign_id = excluded.campaign_id`,
      )
      .bind(channelId, campaignId),
    forgetCurrent(db, channelId),
  ]);
}

/** Detaches the channel from its campaign. The campaign and its characters are kept and remembered. */
export async function unlinkChannel(db: D1Database, channelId: string): Promise<void> {
  await db.batch([
    rememberCurrent(db, channelId),
    db.prepare('DELETE FROM campaign_channels WHERE channel_id = ?').bind(channelId),
  ]);
}

export interface PreviousCampaign {
  id: number;
  game: string;
  /** When this channel last left it; null for a campaign found by server (left before history was kept). */
  left_at: number | null;
  gm_user_id: string | null;
  /** Its characters' names, alphabetically. */
  characters: string[];
}

/**
 * Campaigns this channel can go back to, most recent first: the ones it left, and campaigns in
 * this server that no channel plays and that were left before channel_history existed. Only
 * campaigns with characters, and never the one the channel plays now. At most `limit`.
 */
export async function previousCampaigns(
  db: D1Database,
  channelId: string,
  guildId: string | null,
  limit = 25,
): Promise<PreviousCampaign[]> {
  const { results } = await db
    .prepare(
      `SELECT id, game, left_at, gm_user_id FROM (
         SELECT c.id, c.game, h.left_at, c.gm_user_id FROM channel_history h JOIN campaigns c ON c.id = h.campaign_id
         WHERE h.channel_id = ?1
         UNION ALL
         SELECT c.id, c.game, NULL, c.gm_user_id FROM campaigns c
         WHERE ?2 IS NOT NULL AND c.guild_id = ?2
           AND NOT EXISTS (SELECT 1 FROM campaign_channels cc WHERE cc.campaign_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM channel_history ch WHERE ch.campaign_id = c.id)
       ) ORDER BY left_at IS NULL, left_at DESC, id DESC`,
    )
    .bind(channelId, guildId)
    .all<Omit<PreviousCampaign, 'characters'>>();
  const current = await db
    .prepare('SELECT campaign_id FROM campaign_channels WHERE channel_id = ?')
    .bind(channelId)
    .first<{ campaign_id: number }>();
  const candidates = results.filter((r) => r.id !== current?.campaign_id);
  if (!candidates.length) return [];
  const names = await db
    .prepare(
      `SELECT campaign_id, name FROM characters
       WHERE campaign_id IN (SELECT value FROM json_each(?)) ORDER BY name COLLATE NOCASE`,
    )
    .bind(JSON.stringify(candidates.map((r) => r.id)))
    .all<{ campaign_id: number; name: string }>();
  return candidates
    .map((r) => ({
      ...r,
      characters: names.results.filter((n) => n.campaign_id === r.id).map((n) => plainName(n.name, 80) || 'Unnamed'),
    }))
    .filter((r) => r.characters.length)
    .slice(0, limit);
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
