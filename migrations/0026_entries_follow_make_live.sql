-- Make live gives every entry the status it has on the site version it goes back to. Sites that used it before can have
-- entries whose status says something else than what visitors get, and pages of entries in the bin. The Publisher sets
-- them right after it applies an operation (settleEntries in src/publisher/state.ts). This asks for one rebuild where
-- there is something to set right, so it does not wait for the next change to the site.

INSERT INTO site_ops (kind, idempotency_key, payload_json, created_by, created_at)
SELECT 'rebuild', 'migration:0026', '{"kind":"rebuild"}', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (
    SELECT 1 FROM published_state s JOIN entries e ON e.id = substr(s.key, 7)
    WHERE s.key LIKE 'entry:%' AND (e.deleted_at IS NOT NULL OR e.published_publication_id IS NOT json_extract(s.value_json, '$')))
  OR EXISTS (SELECT 1 FROM entries e WHERE e.published_publication_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM published_state s WHERE s.key = 'entry:' || e.id));

INSERT INTO publish_jobs (id, op_seq, idempotency_key, kind, status, created_at, updated_at)
SELECT lower(hex(randomblob(16))), seq, idempotency_key, 'rebuild', 'waiting', created_at, created_at FROM site_ops WHERE idempotency_key = 'migration:0026';
