-- A note's text as one line of plain words, for the Notes screen's search (src/content/note.ts,
-- noteText). Searching body_json matched the document's own words ("paragraph", "text") and missed a
-- phrase split by bold or a link. Every save of a note writes the column from noteText.
ALTER TABLE entries ADD COLUMN note_text TEXT NOT NULL DEFAULT '';
-- Notes saved before this migration get their text from the stored document: each top-level block's
-- text pieces joined as written, a quote's source after it, and the blocks joined by spaces. The
-- note's next save writes the same text through noteText.
UPDATE entries SET note_text = COALESCE((
  SELECT group_concat(block, ' ') FROM (
    SELECT (SELECT group_concat(piece.value, '') FROM json_tree(top.value) piece WHERE piece.key = 'text' AND piece.type = 'text')
           || COALESCE(' ' || NULLIF(json_extract(top.value, '$.attrs.source'), ''), '') AS block
    FROM json_each(entries.body_json, '$.content') top
    ORDER BY top.key
  )
), '')
WHERE type = 'note' AND json_valid(body_json);
