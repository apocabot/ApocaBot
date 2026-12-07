-- Who runs the campaign (GM, MC...), set with /game gm. A Discord user id, or NULL. It's a
-- record for the table only: it grants no permissions.
ALTER TABLE campaigns ADD COLUMN gm_user_id TEXT;
