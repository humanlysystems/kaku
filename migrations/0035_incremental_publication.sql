-- Fast address lookup for changed entries. All derived output is version-scoped.
CREATE INDEX path_owners_by_owner ON path_owners(owner_kind, owner_id, path);
CREATE INDEX latest_published_article ON entries(type, published_at DESC)
  WHERE status = 'published' AND deleted_at IS NULL;
CREATE INDEX published_redirect_entry ON published_state(value_json)
  WHERE key >= 'redirect:' AND key < 'redirect;';
CREATE INDEX published_schedule_copy ON published_state(json_extract(value_json, '$.publicationId'))
  WHERE key >= 'schedule:' AND key < 'schedule;';
CREATE TABLE publication_intervals (
  root_id TEXT NOT NULL, entry_id TEXT NOT NULL, publication_id TEXT NOT NULL,
  from_seq INTEGER NOT NULL, until_seq INTEGER,
  PRIMARY KEY (root_id,entry_id,from_seq)
);
CREATE INDEX interval_by_copy ON publication_intervals(publication_id);
ALTER TABLE site_versions ADD COLUMN secondary_pending INTEGER NOT NULL DEFAULT 0;
