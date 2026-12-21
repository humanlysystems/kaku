-- The publications each site version was built from, so clean-up can tell which publications a kept
-- site version still needs without reading every stored build input. Written when the version is
-- built, before it can go live.
CREATE TABLE site_version_publications (
  version_id TEXT NOT NULL,
  publication_id TEXT NOT NULL,
  PRIMARY KEY (version_id, publication_id)
);
CREATE INDEX site_version_publications_publication ON site_version_publications (publication_id);

-- 1 once site_version_publications holds this version's publications. Versions built before this
-- migration hold 0 until clean-up fills their rows from the stored build input.
ALTER TABLE site_versions ADD COLUMN publications_recorded INTEGER NOT NULL DEFAULT 0;

-- Publication pruning asks whether any entry still points at a publication.
CREATE INDEX entries_published_publication ON entries (published_publication_id);
CREATE INDEX entries_scheduled_publication ON entries (scheduled_publication_id);
