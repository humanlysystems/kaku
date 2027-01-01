-- The public read model. A slot is private until the single head row points to it.
-- Each member points at an immutable entry_publications row, never a working copy.
CREATE TABLE reader_head (
 id INTEGER PRIMARY KEY CHECK (id=1), slot TEXT NOT NULL, seq INTEGER NOT NULL,
 revision TEXT NOT NULL, changed TEXT NOT NULL, settings TEXT NOT NULL, menus TEXT NOT NULL,
 admin TEXT NOT NULL, origin TEXT NOT NULL, renderer TEXT NOT NULL, videos INTEGER NOT NULL DEFAULT 0, video_date TEXT
);
CREATE TABLE reader_stage (id INTEGER PRIMARY KEY CHECK(id=1), slot TEXT NOT NULL, seq INTEGER NOT NULL, cursor TEXT NOT NULL);
CREATE TABLE reader_entries (
 rid INTEGER PRIMARY KEY,
 slot TEXT NOT NULL, entry TEXT NOT NULL, publication TEXT NOT NULL, path TEXT NOT NULL,
 kind TEXT NOT NULL, section TEXT, dated TEXT NOT NULL, modified TEXT NOT NULL, pinned INTEGER NOT NULL,
 standalone INTEGER NOT NULL, youtube INTEGER NOT NULL, vimeo INTEGER NOT NULL,
 memberships TEXT NOT NULL, search TEXT, cover TEXT, UNIQUE(slot,entry), UNIQUE(slot,path)
);
CREATE INDEX reader_order ON reader_entries(slot,dated DESC,entry);
CREATE INDEX reader_publication ON reader_entries(publication);
CREATE INDEX reader_youtube ON reader_entries(slot) WHERE youtube=1;
CREATE INDEX reader_vimeo ON reader_entries(slot) WHERE vimeo=1;
CREATE TABLE reader_members (
 slot TEXT NOT NULL, list TEXT NOT NULL, entry TEXT NOT NULL, section TEXT NOT NULL,
 priority INTEGER NOT NULL, dated TEXT NOT NULL, label TEXT,
 PRIMARY KEY(slot,list,entry)
);
CREATE INDEX reader_member_entry ON reader_members(slot,entry);
CREATE INDEX reader_page ON reader_members(slot,list,priority,dated DESC,entry);
CREATE INDEX reader_latest ON reader_members(slot,list,dated DESC,entry);
CREATE INDEX reader_neighbour ON reader_members(slot,list,dated,entry);
CREATE TABLE reader_counts (
 slot TEXT NOT NULL, list TEXT NOT NULL, section TEXT NOT NULL, total INTEGER NOT NULL, label TEXT,
 PRIMARY KEY(slot,list,section)
);
CREATE TABLE reader_redirects(slot TEXT NOT NULL, path TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(slot,path));
CREATE INDEX reader_alias ON reader_redirects(slot,entry);
CREATE VIRTUAL TABLE reader_search USING fts5(words, tokenize='unicode61 remove_diacritics 0');
CREATE TRIGGER reader_insert AFTER INSERT ON reader_entries BEGIN
 INSERT INTO reader_members(slot,list,entry,section,priority,dated,label)
 SELECT NEW.slot,json_extract(value,'$[0]'),NEW.entry,coalesce(NEW.section,''),json_extract(value,'$[1]'),NEW.dated,json_extract(value,'$[2]') FROM json_each(NEW.memberships);
 INSERT INTO reader_counts(slot,list,section,total,label)
 SELECT NEW.slot,list,section,1,label FROM reader_members WHERE slot=NEW.slot AND entry=NEW.entry
 ON CONFLICT(slot,list,section) DO UPDATE SET total=total+1;
 INSERT INTO reader_search(rowid,words) SELECT NEW.rowid,json_extract(NEW.search,'$.w') WHERE NEW.search IS NOT NULL;
END;
CREATE TRIGGER reader_delete BEFORE DELETE ON reader_entries BEGIN
 UPDATE reader_counts SET total=total-1 WHERE slot=OLD.slot AND section=coalesce(OLD.section,'')
 AND list IN (SELECT json_extract(value,'$[0]') FROM json_each(OLD.memberships));
 DELETE FROM reader_counts WHERE slot=OLD.slot AND section=coalesce(OLD.section,'') AND total=0
 AND list IN (SELECT json_extract(value,'$[0]') FROM json_each(OLD.memberships));
 DELETE FROM reader_members WHERE slot=OLD.slot AND entry=OLD.entry;
 DELETE FROM reader_search WHERE rowid=OLD.rowid;
END;

-- Old and interrupted slots are reclaimed in small transactions. Recording
-- the slot in the swap transaction makes retirement safe across restarts.
CREATE TABLE reader_retired(slot TEXT PRIMARY KEY);
CREATE TABLE reader_links(slot TEXT NOT NULL, path TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(slot,path));
CREATE INDEX reader_page_paths ON reader_entries(slot,standalone,dated DESC,entry);

-- Only central directory records (no file bodies) for in-progress ZIPs.
CREATE TABLE export_directory (download TEXT NOT NULL, part INTEGER NOT NULL, header BLOB NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(download,part));
CREATE INDEX export_expiry ON export_directory(created);
CREATE INDEX comments_visible_order ON comments(entry_id,created_at,id) WHERE status IN ('approved','deleted');
CREATE INDEX users_generated_slug ON users(created_at,id) WHERE author_slug IS NULL;
