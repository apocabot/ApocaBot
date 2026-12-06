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
