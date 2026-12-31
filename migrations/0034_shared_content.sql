-- Design releases share the original content version and publication membership.
-- The publisher always points directly to the content root.
ALTER TABLE site_versions ADD COLUMN content_id TEXT;
CREATE INDEX site_version_content ON site_versions(content_id) WHERE content_id IS NOT NULL;

-- Connect an edit to the release that first exposed it, across runner retries.
ALTER TABLE publish_jobs ADD COLUMN activated_version_id TEXT;
CREATE INDEX publish_jobs_activation ON publish_jobs(activated_version_id, created_at);
CREATE INDEX publish_jobs_sequence ON publish_jobs(op_seq);

-- A queue retry must not deliver an email while another consumer is sending it.
ALTER TABLE mail_outbox ADD COLUMN sending_until TEXT;
