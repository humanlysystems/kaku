-- The trash of posts, notes, pages and projects. trashed_from holds what an entry was when it was moved
-- there, as JSON, so the list can say so and Undo can put the same published copy back.
ALTER TABLE entries ADD COLUMN trashed_from TEXT;
CREATE INDEX entries_trash ON entries (type, deleted_at) WHERE deleted_at IS NOT NULL;
-- Entries deleted before the trash had a screen could not be restored. They get the full 30 days from now.
UPDATE entries SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE deleted_at IS NOT NULL;
