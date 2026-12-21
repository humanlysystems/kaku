-- A one-line summary of what each site version changed ("Published X", "Settings changed",
-- "3 changes"), worked out from the site operations it applied and kept once it is known.
ALTER TABLE site_versions ADD COLUMN summary TEXT;
