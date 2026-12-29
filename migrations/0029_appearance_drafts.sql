-- One person's unsaved Appearance changes, for their own theme preview. The row holds the settings the
-- preview draws with and never reaches the site: saving goes through the settings and menus tables.
CREATE TABLE appearance_drafts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  draft_json TEXT NOT NULL,
  saved_at TEXT NOT NULL
);
