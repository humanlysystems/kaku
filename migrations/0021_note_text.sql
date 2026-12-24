-- A note's text as one line of plain words, for the Notes screen's search (src/content/note.ts,
-- noteText). Searching body_json matched the document's own words ("paragraph", "text") and missed a
-- phrase split by bold or a link. Every save of a note writes the column from noteText.
-- NULL means not written yet. Notes saved before this migration are filled in by the Worker with
-- noteText itself (fillMissingNoteText in src/content/entries.ts, run before a note search), since SQL
-- cannot split blocks at hard breaks and fold whitespace exactly as noteText does.
ALTER TABLE entries ADD COLUMN note_text TEXT;
-- Keeps the check for notes still to fill a lookup once they are all filled.
CREATE INDEX entries_note_text_missing ON entries (id) WHERE type = 'note' AND note_text IS NULL;
