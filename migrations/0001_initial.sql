-- Campaigns: one game being played. A channel points at exactly one campaign; several channels
-- may share a campaign (/campaign link, Phase 3). guild_id is NULL for campaigns migrated from
-- v1 (which only stored channel IDs) until the first interaction from that channel fills it in.
CREATE TABLE campaigns (
  id         INTEGER PRIMARY KEY,
  guild_id   TEXT,
  game       TEXT    NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX campaigns_guild ON campaigns (guild_id);

CREATE TABLE campaign_channels (
  channel_id  TEXT    PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE
);
CREATE INDEX campaign_channels_campaign ON campaign_channels (campaign_id);

-- One character per player per campaign. stats holds the game's stat values keyed by stat id
-- (numbers, or strings for die stats such as "d8"); feature_state holds data owned by
-- game-specific feature modules (Hx, Debts, Strings...). version is bumped on every update and
-- used for optimistic concurrency so simultaneous commands can't silently overwrite each other.
CREATE TABLE characters (
  id            INTEGER PRIMARY KEY,
  campaign_id   INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  user_id       TEXT    NOT NULL,
  name          TEXT    NOT NULL DEFAULT '',
  stats         TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(stats)),
  feature_state TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(feature_state)),
  version       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (campaign_id, user_id)
);

-- Gear and notes lists (Phase 3 commands), ordered by position within (character, kind).
CREATE TABLE character_items (
  id           INTEGER PRIMARY KEY,
  character_id INTEGER NOT NULL REFERENCES characters (id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (kind IN ('gear', 'note')),
  position     INTEGER NOT NULL,
  text         TEXT    NOT NULL
);
CREATE INDEX character_items_owner ON character_items (character_id, kind, position);
