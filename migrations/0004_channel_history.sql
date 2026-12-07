-- Campaigns a channel used to play: written when /game set, /game load or /campaign link points
-- the channel at another campaign, or /campaign unlink detaches it. /game load lists them so a
-- channel can go back. One row per channel and campaign; left_at is the latest time it was left.
CREATE TABLE channel_history (
  channel_id  TEXT    NOT NULL,
  campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  left_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (channel_id, campaign_id)
);
CREATE INDEX channel_history_campaign ON channel_history (campaign_id);
