-- An entry's body is the editor's own document, stored as JSON (src/content/body.ts).
-- Renames a column, which later migrations do not: no release had shipped with the old name.
ALTER TABLE entries RENAME COLUMN body_md TO body_json;
