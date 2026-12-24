-- Themes an owner uploads in Appearance › Themes (docs/design.md, "Uploading a theme"). A theme is one
-- row, found again by the name in its theme.json, so a later zip with the same name is a new version of
-- it. Every version is kept until the theme is deleted. The files live in R2 under
-- themes/<theme id>/<version id>/: the original zip, the checked and compiled bundle, and each asset.
-- A site version records the version it was built with in its appearance setting
-- (uploaded-<theme id>-<version id>), so making an older site version live brings that version back.
CREATE TABLE uploaded_themes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  current_version_id TEXT NOT NULL,
  -- An uploaded theme's scripts run on the site's own origin, so they stay off until the owner turns them on.
  scripts_enabled INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uploaded_themes_name ON uploaded_themes (name COLLATE NOCASE);

-- status is 'checked' after the check passes and 'installed' once the owner chooses Install. A checked
-- version that is never installed is removed with its files by the daily clean-up.
CREATE TABLE uploaded_theme_versions (
  id TEXT PRIMARY KEY,
  theme_id TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  -- [{ "path": "scripts/menu.js", "bytes": 3012 }], for the check's warnings and the scripts switch.
  scripts_json TEXT NOT NULL,
  has_screenshot INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('checked', 'installed')),
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX uploaded_theme_versions_theme ON uploaded_theme_versions (theme_id, uploaded_at);
CREATE INDEX uploaded_theme_versions_checked ON uploaded_theme_versions (status, uploaded_at);
