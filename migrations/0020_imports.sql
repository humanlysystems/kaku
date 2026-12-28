-- Integrations › Import (ImportUpload to ImportDone mockups). An import is read once on upload; its
-- items, already in the editor's document format, wait in R2 under imports/<id>/ until the run adds
-- them. These tables hold where the run is and what it did, for the progress and done screens.
CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('wordpress', 'ghost', 'tumblr', 'medium', 'substack', 'blogger')),
  file_name TEXT NOT NULL,
  file_bytes INTEGER NOT NULL,
  -- ready: read and waiting for Start import; running and stopping: the queue is working on it;
  -- stopped, done and failed: finished, with what was imported kept.
  status TEXT NOT NULL CHECK (status IN ('ready', 'running', 'stopping', 'stopped', 'done', 'failed')),
  -- What the file holds, as the preview shows it.
  found_json TEXT NOT NULL,
  -- The owner's choices at Start import: sections, authors, images, comments and status.
  choices_json TEXT,
  -- The step the run is on and how far into it, so each queue message picks up where the last stopped.
  step TEXT NOT NULL DEFAULT 'items',
  progress_json TEXT NOT NULL DEFAULT '{}',
  -- Only one queue message works on an import at a time: it holds this lease while it runs.
  lease_id TEXT,
  lease_until TEXT,
  error TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX imports_status ON imports (status);

-- One row per post or page in the file, in file order.
CREATE TABLE import_items (
  import_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('post', 'page')),
  title TEXT NOT NULL,
  -- Goes live when the import finishes (published in the file, and "Keep each item's state" chosen).
  live INTEGER NOT NULL DEFAULT 0,
  entry_id TEXT,
  -- 1 once the entry holds the item's text; a draft made by a message that then failed has entry_id only.
  added INTEGER NOT NULL DEFAULT 0,
  old_paths_json TEXT NOT NULL DEFAULT '[]',
  changed INTEGER NOT NULL DEFAULT 0,
  unreadable INTEGER NOT NULL DEFAULT 0,
  -- Set by the publish step: 1 when the item is live, 2 when it was left alone because someone had deleted, edited or unpublished it.
  published INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (import_id, seq)
);

-- One row per image address the imported bodies use.
CREATE TABLE import_images (
  import_id TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'copied', 'not_found', 'timeout', 'refused', 'too_large', 'not_image', 'failed', 'over_limit')),
  media_url TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  -- The first post or page that uses it, for "used in <title>".
  used_in TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (import_id, url)
);

-- The redirects an import made, with the old address as the old site wrote it.
CREATE TABLE import_redirects (
  import_id TEXT NOT NULL,
  from_path TEXT NOT NULL,
  from_written TEXT NOT NULL,
  to_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('item', 'category')),
  state TEXT NOT NULL CHECK (state IN ('added', 'taken')),
  PRIMARY KEY (import_id, from_path)
);
