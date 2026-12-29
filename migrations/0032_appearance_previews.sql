-- The unsaved Appearance changes a theme preview draws with. Each admin tab has a draft of its own, and each
-- change is a new revision: a preview's address names both, so its page, links and styles come from one row.
-- Rows never reach the site and are deleted once they expire. appearance_drafts (0029) held one draft per
-- person; it stays because Kaku 1.2.0 reads it, and a site can go back to that version.
CREATE TABLE appearance_previews (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  draft_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_id, draft_id, revision)
);
CREATE INDEX appearance_previews_expires ON appearance_previews (expires_at);
