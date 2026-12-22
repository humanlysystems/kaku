-- When a comment or message went to Spam, or a comment was deleted, so clean-up can erase it 30 days
-- later. The daily run fills it in (src/forms/cleanup.ts); a change made by a person clears it.
ALTER TABLE comments ADD COLUMN discarded_at TEXT;
ALTER TABLE messages ADD COLUMN discarded_at TEXT;
