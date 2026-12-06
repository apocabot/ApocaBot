-- Custom moves a table writes for its campaign (v1's !newmove). Used through /move like game moves.
-- roll is a dice expression ("+str", "2d6+1", "1d6") or '' for a text-only move. When the roll is
-- 2d6 plus modifiers, the outcome columns are shown by band.
CREATE TABLE custom_moves (
  id          INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  slug        TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  roll        TEXT    NOT NULL DEFAULT '',
  text        TEXT    NOT NULL,
  critical    TEXT,
  hit         TEXT,
  partial     TEXT,
  miss        TEXT,
  created_by  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (campaign_id, slug)
);
