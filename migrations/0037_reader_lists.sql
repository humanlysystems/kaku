-- Seek children of public comments and standalone entries of a given type.
CREATE INDEX comments_children ON comments(entry_id,parent_id) WHERE status IN ('approved','deleted');
CREATE INDEX reader_kind_entry ON reader_entries(slot,kind,entry) WHERE standalone=1;
