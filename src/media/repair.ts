// "Check older pictures" in Media: brings pictures from before up to what an upload gets now. A phone photo that is shown
// on its side gets the size it is shown at, and a photo that says where it was taken is replaced at the same address by
// one that does not, with the file as uploaded kept beside it (store.ts). Nothing is uploaded again and no address changes.
//
// A few files are done per request and each is marked, so a check that was left goes on where it stopped.

import { MEDIA_LIMITS } from "../config";
import { recordOp } from "../publisher/ops";
import { withoutLocation } from "./location";
import { MediaError, sniffMedia } from "./sniff";
import { httpMetadata, type MediaRow, originalKey } from "./store";

/** A PDF has neither a size nor a place that is read. */
const UNCHECKED = "checked = 0 AND mime LIKE 'image/%' AND trashed_at IS NULL";

export const picturesToCheck = async (db: D1Database): Promise<number> => (await db.prepare(`SELECT COUNT(*) AS n FROM media WHERE ${UNCHECKED}`).first<number>("n")) ?? 0;

export interface PictureCheck {
  /** Pictures that had the size of one lying on its side. */
  sizesFixed: number;
  placesRemoved: number;
  /** Files missing from storage, or that cannot be read. They are left as they are. */
  unreadable: number;
  /** Pictures still to check. */
  left: number;
  /** The build that brings new sizes to the site, or null when none changed. */
  jobId: string | null;
}

interface Findings {
  width: number | null;
  height: number | null;
  placeRemoved: boolean;
  hasOriginal: boolean;
}

/** Reads the file and removes its place; null when there is no file to read. The row is the caller's to change. */
async function checkFile(env: Env, media: MediaRow): Promise<Findings | null> {
  const stored = await env.MEDIA.get(media.r2_key);
  if (!stored) return null;
  if (stored.size > MEDIA_LIMITS.maxBytes) {
    await stored.body.cancel();
    return null;
  }
  const bytes = new Uint8Array(await stored.arrayBuffer());
  try {
    const sniffed = sniffMedia(bytes);
    const cleaned = withoutLocation(bytes);
    if (cleaned) {
      // The uploaded file is safe before the public one changes.
      await env.MEDIA.put(originalKey(media.r2_key), bytes, { httpMetadata: { contentType: media.mime } });
      await env.MEDIA.put(media.r2_key, cleaned, { httpMetadata: httpMetadata(sniffed, media.filename) });
    }
    // A check cut off after replacing the file finds nothing to remove the next time, but the uploaded file is there.
    const hasOriginal = cleaned !== null || (await env.MEDIA.head(originalKey(media.r2_key))) !== null;
    return { width: sniffed.width, height: sniffed.height, placeRemoved: cleaned !== null, hasOriginal };
  } catch (error) {
    if (error instanceof MediaError) return null;
    throw error;
  }
}

/** Checks the next few pictures and says what it found and how many are left. */
export async function checkNextPictures(env: Env, userId: string): Promise<PictureCheck> {
  const { results } = await env.DB.prepare(`SELECT * FROM media WHERE ${UNCHECKED} ORDER BY id LIMIT ?`).bind(MEDIA_LIMITS.checkedPerRequest).all<MediaRow>();
  const done = { sizesFixed: 0, placesRemoved: 0, unreadable: 0 };
  let jobId: string | null = null;
  // One at a time: each file is held in memory whole.
  for (const media of results) {
    const found = await checkFile(env, media);
    const isSizeFixed = found !== null && (found.width !== media.width || found.height !== media.height);
    // The site's pages name the size, so a new one is published. The mark goes with it: neither is stored without the other.
    const op = isSizeFixed ? recordOp(env.DB, { kind: "media", mediaId: media.id, isSize: true }, `media-size:${media.id}`, userId) : null;
    const { width, height, hasOriginal } = found ?? { width: media.width, height: media.height, hasOriginal: media.has_original === 1 };
    await env.DB.batch([...(op?.statements ?? []), env.DB.prepare("UPDATE media SET width = ?, height = ?, has_original = ?, checked = 1 WHERE id = ?").bind(width, height, hasOriginal ? 1 : 0, media.id)]);
    jobId = op?.jobId ?? jobId;
    if (isSizeFixed) done.sizesFixed += 1;
    if (found?.placeRemoved) done.placesRemoved += 1;
    if (!found) done.unreadable += 1;
  }
  return { ...done, left: await picturesToCheck(env.DB), jobId };
}
