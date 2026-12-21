-- Kaku schema. Times are UTC ISO-8601 strings; ids are random 16-byte values in hex.
-- Migrations only add tables and columns (see docs/design.md, "Updates").

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'author')),
  admin_theme TEXT NOT NULL DEFAULT 'auto' CHECK (admin_theme IN ('light', 'dark', 'auto')),
  first_sign_in_at TEXT,
  -- Set once the person registers a passkey: from then on, losing every passkey means adding a new one.
  passkey_required INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  disabled_at TEXT
);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'author')),
  token_hash TEXT NOT NULL UNIQUE,
  delivery_status TEXT NOT NULL DEFAULT 'queued' CHECK (delivery_status IN ('queued', 'sent', 'failed', 'printed')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  invited_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX invites_email ON invites (email);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  algorithm INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX passkeys_user ON passkeys (user_id);

CREATE TABLE auth_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'sign_in')),
  session_id TEXT,
  user_id TEXT,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE sign_in_codes (
  id TEXT PRIMARY KEY,
  email_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX sign_in_codes_email ON sign_in_codes (email_hash, created_at);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  authenticated_at TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('passkey', 'code', 'invite')),
  user_agent TEXT NOT NULL DEFAULT '',
  ip_prefix TEXT NOT NULL DEFAULT '',
  ended_at TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- What visitors get, written only by the Publisher while applying site_ops in order.
CREATE TABLE published_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  op_seq INTEGER NOT NULL
);

CREATE TABLE menus (
  location TEXT PRIMARY KEY CHECK (location IN ('header', 'footer')),
  items_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('post', 'page', 'project')),
  public_path TEXT NOT NULL,
  section TEXT,
  slug TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published')),
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  body_md TEXT NOT NULL DEFAULT '',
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
CREATE INDEX entries_type_status ON entries (type, status, updated_at);
CREATE INDEX entries_scheduled ON entries (scheduled_for) WHERE scheduled_for IS NOT NULL;

CREATE TABLE path_owners (
  path TEXT PRIMARY KEY,
  match TEXT NOT NULL DEFAULT 'exact' CHECK (match IN ('exact', 'prefix')),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('entry', 'redirect', 'generated', 'system', 'section')),
  owner_id TEXT NOT NULL
);

CREATE TABLE path_holds (
  path TEXT NOT NULL,
  holder_kind TEXT NOT NULL CHECK (holder_kind IN ('working', 'publication', 'site_version', 'scheduled')),
  holder_id TEXT NOT NULL,
  PRIMARY KEY (path, holder_kind, holder_id)
);
CREATE INDEX path_holds_holder ON path_holds (holder_kind, holder_id);

CREATE TABLE entry_publications (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at TEXT NOT NULL
);
CREATE INDEX entry_publications_entry ON entry_publications (entry_id);

CREATE TABLE entry_revisions (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL
);
CREATE INDEX entry_revisions_entry ON entry_revisions (entry_id, saved_at);

CREATE TABLE terms (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('category', 'tag')),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE (kind, slug)
);

CREATE TABLE entry_terms (
  entry_id TEXT NOT NULL,
  term_id TEXT NOT NULL,
  PRIMARY KEY (entry_id, term_id)
);

-- Every change to what is published, numbered. Rows never change after they are written.
CREATE TABLE site_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE publish_jobs (
  id TEXT PRIMARY KEY,
  op_seq INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('publish', 'unpublish', 'rebuild', 'schedule', 'make_live')),
  entry_id TEXT,
  publication_id TEXT,
  site_version_id TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'building', 'done', 'failed', 'superseded')),
  lease_until TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX publish_jobs_status ON publish_jobs (status, created_at);

CREATE TABLE site_versions (
  id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  list_key TEXT NOT NULL,
  build_input_key TEXT NOT NULL,
  applied_seq INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('building', 'live', 'replaced', 'failed')),
  started_at TEXT NOT NULL,
  live_at TEXT,
  error TEXT
);
CREATE INDEX site_versions_started ON site_versions (started_at);

CREATE TABLE redirects (
  from_path TEXT PRIMARY KEY,
  match TEXT NOT NULL DEFAULT 'exact' CHECK (match IN ('exact', 'prefix')),
  to_url TEXT NOT NULL,
  code INTEGER NOT NULL DEFAULT 301 CHECK (code IN (301, 302)),
  owner_entry_id TEXT,
  hits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  folder TEXT NOT NULL DEFAULT 'library',
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  alt TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  variants_json TEXT NOT NULL DEFAULT '[]',
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  trashed_at TEXT
);
CREATE INDEX media_uploaded ON media (uploaded_at);

CREATE TABLE media_refs (
  media_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL CHECK (ref_kind IN ('working', 'publication', 'revision', 'site_version', 'menu', 'setting')),
  ref_id TEXT NOT NULL,
  PRIMARY KEY (media_id, ref_kind, ref_id)
);
CREATE INDEX media_refs_ref ON media_refs (ref_kind, ref_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  body TEXT NOT NULL,
  body_translated TEXT,
  language TEXT,
  spam_score REAL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'spam', 'archived')),
  note TEXT,
  created_at TEXT NOT NULL,
  ip_hash TEXT NOT NULL
);
CREATE INDEX messages_status ON messages (status, created_at);
CREATE INDEX messages_email ON messages (email_hash);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  parent_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  email TEXT,
  email_hash TEXT,
  body TEXT NOT NULL,
  user_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'approved', 'spam', 'deleted')),
  spam_score REAL,
  created_at TEXT NOT NULL,
  ip_hash TEXT NOT NULL
);
CREATE INDEX comments_entry ON comments (entry_id, status, created_at);
CREATE INDEX comments_email ON comments (email_hash);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('done', 'refused', 'failed')),
  ip_prefix TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX audit_log_at ON audit_log (at);

-- Mail waiting for the mail queue consumer; the row is the record, the queue message only a nudge.
CREATE TABLE mail_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  to_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  related_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX mail_outbox_status ON mail_outbox (status, created_at);

-- Rows that the design says never change are protected in the database itself.
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log rows never change'); END;
CREATE TRIGGER site_ops_no_update BEFORE UPDATE ON site_ops BEGIN SELECT RAISE(ABORT, 'site_ops rows never change'); END;
CREATE TRIGGER entry_publications_no_update BEFORE UPDATE ON entry_publications BEGIN SELECT RAISE(ABORT, 'publications never change'); END;
