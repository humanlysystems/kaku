-- The approximate place a session signed in from, "City, CC", as the Signed in on rows show it.
ALTER TABLE sessions ADD COLUMN place TEXT NOT NULL DEFAULT '';
