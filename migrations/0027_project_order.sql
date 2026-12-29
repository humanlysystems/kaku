-- The order of the projects is an operation of its own (src/content/project-order.ts). Before this, a reorder changed
-- the admin's list only, and visitors kept the order each project was published with. Sites with projects get the
-- order their Projects screen shows.

INSERT INTO site_ops (kind, idempotency_key, payload_json, created_by, created_at)
SELECT 'order', 'migration:0027', json_object('kind', 'order', 'positions', json_group_object(id, place)), NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY menu_order, title) - 1 AS place FROM entries WHERE type = 'project' AND deleted_at IS NULL)
HAVING COUNT(*) > 0;

UPDATE entries SET menu_order = place.value
FROM site_ops o, json_each(o.payload_json, '$.positions') place
WHERE o.idempotency_key = 'migration:0027' AND entries.id = place.key;

INSERT INTO publish_jobs (id, op_seq, idempotency_key, kind, status, created_at, updated_at)
SELECT lower(hex(randomblob(16))), seq, idempotency_key, 'rebuild', 'waiting', created_at, created_at FROM site_ops WHERE idempotency_key = 'migration:0027';
