-- Which item of which old site an imported entry came from, as a hash, so importing a newer or the same
-- export file again leaves out what is already here. Empty for items imported before this column existed.
ALTER TABLE import_items ADD COLUMN source_ref TEXT;
CREATE INDEX import_items_source_ref ON import_items (source_ref) WHERE source_ref IS NOT NULL;
