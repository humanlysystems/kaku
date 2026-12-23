-- Fonts uploaded in Appearance › Style › Your fonts. The files live in R2 under fonts/<id>/<style>.woff2;
-- styles_json lists which of regular, italic and bold the family has. Family names are unique, without
-- regard to case, since the font menus list them by name.
CREATE TABLE fonts (
  id TEXT PRIMARY KEY,
  family TEXT NOT NULL,
  styles_json TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE UNIQUE INDEX fonts_family ON fonts (family COLLATE NOCASE);
