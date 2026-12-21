-- Background checks, owner notifications, erasure and the first-comment hold.

-- Site-wide values that are not settings: the time of the latest erase (Make live refuses a site
-- version built before it) and when each kind of owner notification last went out. The
-- notification rows double as the hourly claim: a run takes the slot by changing the value it read.
CREATE TABLE site_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- A keyed hash of the commenter's name, so a known commenter matches by name and address as in
-- WordPress. Rows stored before this column have none and match nobody, so such a person has one
-- comment held again.
ALTER TABLE comments ADD COLUMN name_hash TEXT;

-- Set while a cron run re-checks the row, so an overlapping run leaves it alone.
ALTER TABLE comments ADD COLUMN checking_until TEXT;
ALTER TABLE messages ADD COLUMN checking_until TEXT;
