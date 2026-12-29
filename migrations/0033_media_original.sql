-- 1 when the file as it was uploaded is kept beside the public one, because the public one had the place it was taken
-- removed (src/media/location.ts). Only the admin can download it.
ALTER TABLE media ADD COLUMN has_original INTEGER NOT NULL DEFAULT 0;
-- 1 once the size in the row is the one the picture is shown at and its public file says no place. Uploads are stored that
-- way; pictures from before are brought up to it by "Check older pictures" in Media (src/media/repair.ts).
ALTER TABLE media ADD COLUMN checked INTEGER NOT NULL DEFAULT 0;
