-- Sign-in additions to the first schema.

-- Set once the person registers a passkey: from then on, losing every passkey means adding a new one.
ALTER TABLE users ADD COLUMN passkey_required INTEGER NOT NULL DEFAULT 0;

-- Email addresses are stored lowercased; these indexes keep two spellings of one address apart.
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));
CREATE INDEX invites_email_lower ON invites (lower(email));

-- Rows that the design says never change are protected in the database itself.
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log rows never change'); END;
CREATE TRIGGER site_ops_no_update BEFORE UPDATE ON site_ops BEGIN SELECT RAISE(ABORT, 'site_ops rows never change'); END;
CREATE TRIGGER entry_publications_no_update BEFORE UPDATE ON entry_publications BEGIN SELECT RAISE(ABORT, 'publications never change'); END;

-- Challenges are looked up by value on every passkey ceremony.
CREATE UNIQUE INDEX auth_challenges_challenge ON auth_challenges (challenge);
