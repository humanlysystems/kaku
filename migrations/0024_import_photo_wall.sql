-- 1 for an item a WordPress page builder made as a photo wall or slider. Once its photos are copied into
-- Media, the import gathers each run of them into a gallery, so the page keeps its photos together.
ALTER TABLE import_items ADD COLUMN photo_wall INTEGER NOT NULL DEFAULT 0;
