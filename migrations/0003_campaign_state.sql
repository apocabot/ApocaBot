-- Campaign-wide state: stats shared by the table (Masks Team, The Veil Prep) and table options
-- (e.g. "mark Potential on a miss"). JSON: { "stats": {...}, "options": {...} }. version gives
-- campaign updates the same optimistic concurrency as characters.
ALTER TABLE campaigns ADD COLUMN state TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state));
ALTER TABLE campaigns ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
