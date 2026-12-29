-- Make live writes the version's settings and menus to the admin's own rows too (src/publisher/restore.ts). Before this
-- it changed the published ones only, and the next save in Settings, Appearance or Menus put the rest of its group back.
-- A group whose last change was a Make live gets what visitors see; one saved after it keeps the save.

-- Reading and appearance go together, as section layouts belong to the theme. Both stay as they are when the admin could
-- not save them again: the theme or a font was removed since, or something else has a section's address.
INSERT INTO settings (key, value_json, updated_at, updated_by)
SELECT part.key, part.value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
FROM published_state live, json_each(live.value_json, '$.settings') part
WHERE live.key = 'settings' AND part.key IN ('general', 'reading', 'seo', 'appearance')
  AND (SELECT COALESCE(MAX(seq), 0) FROM site_ops WHERE kind = 'make_live' AND seq <= (SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = 'applied_seq'))
    > (SELECT COALESCE(MAX(o.seq), 0) FROM site_ops o WHERE o.kind = 'settings'
         AND (json_type(o.payload_json, '$.groups') IS NULL OR EXISTS (SELECT 1 FROM json_each(o.payload_json, '$.groups') changed WHERE changed.value = part.key)))
  AND (part.key IN ('general', 'seo') OR (
    NOT EXISTS (SELECT 1 FROM published_state kept, json_each(kept.value_json) font WHERE kept.key = 'fonts' AND json_extract(font.value, '$.id') NOT IN (SELECT id FROM fonts))
    AND (json_extract(live.value_json, '$.settings.appearance.theme') NOT LIKE 'uploaded-%'
      OR EXISTS (SELECT 1 FROM uploaded_themes t WHERE 'uploaded-' || t.id || '-' || t.current_version_id = json_extract(live.value_json, '$.settings.appearance.theme')))
    AND NOT EXISTS (SELECT 1 FROM json_each(live.value_json, '$.settings.reading.sections') section JOIN path_owners o ON o.path = json_extract(section.value, '$.path')
      WHERE o.owner_kind = 'redirect' OR EXISTS (SELECT 1 FROM path_holds h WHERE h.path = o.path AND h.holder_kind = 'working'))))
ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

INSERT INTO menus (location, items_json, updated_at, updated_by)
SELECT part.key, part.value, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
FROM published_state live, json_each(live.value_json) part
WHERE live.key = 'menus' AND part.key IN ('header', 'footer')
  AND (SELECT COALESCE(MAX(seq), 0) FROM site_ops WHERE kind = 'make_live' AND seq <= (SELECT CAST(value_json AS INTEGER) FROM published_state WHERE key = 'applied_seq'))
    > (SELECT COALESCE(MAX(o.seq), 0) FROM site_ops o WHERE o.kind = 'menus'
         AND (json_type(o.payload_json, '$.locations') IS NULL OR EXISTS (SELECT 1 FROM json_each(o.payload_json, '$.locations') changed WHERE changed.value = part.key)))
ON CONFLICT (location) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
