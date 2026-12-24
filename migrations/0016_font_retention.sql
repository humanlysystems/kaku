-- An uploaded font stays in R2 while a kept site version was built with it, so making that version
-- live again draws it in its own fonts. fonts_json lists the ids of the uploaded fonts a version's
-- heading and body fonts draw; it is NULL for versions built before this column, which keep every
-- removed font's files until they are no longer kept. A removed font waits in removed_fonts until no kept version
-- names it, and the Publisher's clean-up then deletes its files.
ALTER TABLE site_versions ADD COLUMN fonts_json TEXT;
CREATE TABLE removed_fonts (
  id TEXT PRIMARY KEY,
  styles_json TEXT NOT NULL,
  removed_at TEXT NOT NULL
);

-- The approximate place a sign-in came from, "City, CC", from Cloudflare's reading of the address.
-- Only sign-in rows carry it (Your account › Security, "Where").
ALTER TABLE audit_log ADD COLUMN place TEXT NOT NULL DEFAULT '';
