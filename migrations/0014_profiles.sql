-- Each person's public profile (Your account › Profile): the bio, website, social links, photo and
-- author page address, and whether their author box ends their posts. The display name stays in
-- users.name. Visitors see these only through a site version (src/publisher/build.ts).
ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN website TEXT NOT NULL DEFAULT '';
-- Handles without the address part, keyed by network, as in Settings › General.
ALTER TABLE users ADD COLUMN social_json TEXT NOT NULL DEFAULT '{}';
-- The part after /author/. NULL until the person or an owner saves one; until then the address comes
-- from the name (authorSlugs in src/content/profiles.ts).
ALTER TABLE users ADD COLUMN author_slug TEXT;
ALTER TABLE users ADD COLUMN author_box INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN photo_media_id TEXT;
CREATE UNIQUE INDEX users_author_slug ON users (author_slug);

-- Where a redirect in the redirects table came from: an import, or added by hand in Settings › Reading.
-- Redirects left by an entry's address change live in published_state and are owned by the entry.
ALTER TABLE redirects ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('import', 'manual'));
