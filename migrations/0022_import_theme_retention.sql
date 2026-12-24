-- A deleted uploaded theme leaves the Themes list at once, but the files of each of its versions stay
-- in R2 while a kept site version was built with it, so Make live on that site version draws it in its
-- own theme. site_versions.theme holds the appearance setting's theme value the version was built
-- with; it is NULL for versions built before this column, which keep every removed theme version until
-- they are no longer kept. The Publisher's clean-up deletes a removed version's files, then its row.
ALTER TABLE site_versions ADD COLUMN theme TEXT;
CREATE TABLE removed_theme_versions (
  id TEXT PRIMARY KEY,
  theme_id TEXT NOT NULL,
  removed_at TEXT NOT NULL
);

-- An import's operations go live together: while its row is here and the import runs, the Publisher
-- applies no operation numbered from from_seq on (src/publisher/holds.ts). When the import ends,
-- released_through records its last operation, and the Publisher builds nothing in the middle of
-- from_seq..released_through; the row goes once that range is applied.
CREATE TABLE publish_holds (
  import_id TEXT PRIMARY KEY,
  from_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  released_through INTEGER
);

-- Why an item published on the old site came in as a draft: 'password' (password-protected in
-- WordPress) or 'members' (members, paid or tier visibility in Ghost); NULL for the rest.
ALTER TABLE import_items ADD COLUMN drafted TEXT CHECK (drafted IN ('password', 'members'));

-- import_images gains the state 'no_origin': a Ghost image written with __GHOST_URL__ in an export
-- that does not name the old site's address. SQLite cannot change a CHECK in place, so the table is
-- made again with its rows.
CREATE TABLE import_images_next (
  import_id TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'copied', 'not_found', 'timeout', 'refused', 'too_large', 'not_image', 'failed', 'over_limit', 'no_origin')),
  media_url TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  used_in TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (import_id, url)
);
INSERT INTO import_images_next (import_id, url, state, media_url, bytes, used_in) SELECT import_id, url, state, media_url, bytes, used_in FROM import_images;
DROP TABLE import_images;
ALTER TABLE import_images_next RENAME TO import_images;
