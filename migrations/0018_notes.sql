-- Notes are a fourth kind of entry (docs/design.md, "Notes"). entries.type has a CHECK that names
-- the kinds, and SQLite cannot change a CHECK in place, so the table is copied into one whose CHECK
-- also allows 'note', with every column, row and index as before. No other table refers to entries
-- with a foreign key, so dropping the old table breaks nothing.
CREATE TABLE entries_with_notes (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('post', 'note', 'page', 'project')),
  public_path TEXT NOT NULL,
  section TEXT,
  slug TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published')),
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  body_json TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  cover_media_id TEXT,
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  preview_title TEXT NOT NULL DEFAULT '',
  preview_description TEXT NOT NULL DEFAULT '',
  fields_json TEXT NOT NULL DEFAULT '{}',
  menu_order INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  published_publication_id TEXT,
  published_at TEXT,
  scheduled_publication_id TEXT,
  scheduled_for TEXT,
  schedule_revision INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  save_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);
INSERT INTO entries_with_notes (id, type, public_path, section, slug, status, title, subtitle, body_json, excerpt, cover_media_id, seo_title, seo_description, preview_title, preview_description, fields_json, menu_order, pinned, published_publication_id, published_at, scheduled_publication_id, scheduled_for, schedule_revision, version, save_id, created_by, created_at, updated_at, updated_by, deleted_at)
  SELECT id, type, public_path, section, slug, status, title, subtitle, body_json, excerpt, cover_media_id, seo_title, seo_description, preview_title, preview_description, fields_json, menu_order, pinned, published_publication_id, published_at, scheduled_publication_id, scheduled_for, schedule_revision, version, save_id, created_by, created_at, updated_at, updated_by, deleted_at FROM entries;
DROP TABLE entries;
ALTER TABLE entries_with_notes RENAME TO entries;
CREATE INDEX entries_type_status ON entries (type, status, updated_at);
CREATE INDEX entries_scheduled ON entries (scheduled_for) WHERE scheduled_for IS NOT NULL;
CREATE INDEX entries_published_publication ON entries (published_publication_id);
CREATE INDEX entries_scheduled_publication ON entries (scheduled_publication_id);
