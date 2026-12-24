-- The entry version the import last saved for an item. When the import publishes the item for the first
-- time and the entry still has this version, nobody has edited it since, so its updated time is its
-- original date; an entry someone edited in between takes the real time.
ALTER TABLE import_items ADD COLUMN saved_version INTEGER;
