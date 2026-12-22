-- True once a comment that visitors could see was marked as spam or deleted. Kept site versions still
-- hold such a comment, so erasing it drops those versions too (src/forms/cleanup.ts). Comments already
-- discarded count as seen, because nothing recorded whether they were.
ALTER TABLE comments ADD COLUMN was_public INTEGER NOT NULL DEFAULT 0;
UPDATE comments SET was_public = 1 WHERE status IN ('spam', 'deleted');
