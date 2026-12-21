-- Milestone 6 additions.

-- Integration secrets (AI provider keys and settings, the Akismet key), sealed with AES-256-GCM
-- under a key derived from HASH_SECRET. See src/ai/keys.ts.
CREATE TABLE integration_keys (
  name TEXT PRIMARY KEY,
  iv BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  updated_at TEXT NOT NULL
);

-- The admin's comment folders and the cron's re-check both read comments by status and age.
CREATE INDEX comments_status ON comments (status, created_at);
