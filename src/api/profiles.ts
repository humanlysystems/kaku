// Public profiles (Account and UserProfileEdit mockups): each person edits their own under Your
// account › Profile, and an owner can edit anyone's from Users. A save that changes what visitors see
// records a site operation, so the next site version redraws the person's posts and author page.

import { type ApiContext, auditFor, requireCapability, requireSession } from "./context";
import { socialHandle } from "./settings";
import { PROFILE_LIMITS } from "../config";
import { authorPath, authorSlugProblem, authorSlugs, parseSocial, photoFits, PROFILE_COLUMNS, type ProfileRow, type SocialHandles, websiteUrl } from "../content/profiles";
import { SOCIAL_NETWORKS, type SocialNetwork } from "../db/settings";
import { randomId } from "../lib/crypto";
import { recordOp, sendJob } from "../publisher/ops";
import { badRequest, conflict, json, notFound, readJson } from "../http/respond";
import { asBody, type Body, bool, text } from "../http/validate";
import type { Router } from "../http/router";

const SLUG_TAKEN = "Another person’s author page uses this address. Pick a different one.";
const BIO_TOO_LONG = `Shorten the bio to ${PROFILE_LIMITS.bioChars} characters to save.`;

interface MediaRow {
  id: string;
  r2_key: string;
  mime: string;
  width: number | null;
  height: number | null;
  variants_json: string;
}

/** What the Profile tab shows and saves. */
interface ProfileView {
  name: string;
  bio: string;
  website: string;
  social: SocialHandles;
  slug: string;
  path: string;
  showBox: boolean;
  photo: { id: string; url: string; variants: number[] } | null;
}

async function profileRows(db: D1Database): Promise<ProfileRow[]> {
  return (await db.prepare(`SELECT ${PROFILE_COLUMNS} FROM users`).all<ProfileRow>()).results;
}

async function photoOf(db: D1Database, mediaId: string | null): Promise<MediaRow | null> {
  if (!mediaId) return null;
  return db.prepare("SELECT id, r2_key, mime, width, height, variants_json FROM media WHERE id = ? AND trashed_at IS NULL").bind(mediaId).first<MediaRow>();
}

async function viewOf(db: D1Database, userId: string): Promise<ProfileView> {
  const rows = await profileRows(db);
  const row = rows.find((candidate) => candidate.id === userId);
  if (!row) throw notFound();
  const slug = authorSlugs(rows).get(userId) ?? "";
  const photo = await photoOf(db, row.photo_media_id);
  return {
    name: row.name,
    bio: row.bio,
    website: row.website,
    social: parseSocial(row.social_json),
    slug,
    path: authorPath(slug),
    showBox: row.author_box === 1,
    photo: photo ? { id: photo.id, url: `/${photo.r2_key}`, variants: JSON.parse(photo.variants_json) as number[] } : null,
  };
}

/** The profile a save asks for, checked field by field; every limit the screen shows is enforced here. */
interface ProfileInput {
  name: string;
  bio: string;
  website: string;
  social: SocialHandles;
  slug: string;
  showBox: boolean;
  photoMediaId: string | null;
}

function readSocial(value: unknown): SocialHandles {
  const social = asBody(value ?? {});
  const handles: SocialHandles = {};
  for (const network of Object.keys(social)) {
    if (!(SOCIAL_NETWORKS as readonly string[]).includes(network)) throw badRequest(`Unknown social network ${network}.`, { field: "social" });
    const handle = socialHandle(social, network as SocialNetwork);
    if (handle) handles[network as SocialNetwork] = handle;
  }
  return handles;
}

function readProfile(body: Body): ProfileInput {
  // The screen's own wording, rather than the generic "too long", since the counter says the same.
  if (typeof body.bio === "string" && body.bio.trim().length > PROFILE_LIMITS.bioChars) throw badRequest(BIO_TOO_LONG, { field: "bio" });
  const website = text(body, "website", { max: PROFILE_LIMITS.websiteChars, optional: true });
  if (website && !websiteUrl(website)) throw badRequest("Enter the full address, starting with https://.", { field: "website" });
  const slug = text(body, "slug", { max: PROFILE_LIMITS.authorSlugChars + 1, optional: true }).toLowerCase();
  const slugProblem = authorSlugProblem(slug);
  if (slugProblem) throw badRequest(slugProblem, { field: "slug" });
  return {
    name: text(body, "name", { max: PROFILE_LIMITS.nameChars }),
    bio: text(body, "bio", { max: PROFILE_LIMITS.bioChars, optional: true }),
    website,
    social: readSocial(body.social),
    slug,
    showBox: bool(body, "showBox", true),
    photoMediaId: body.photoMediaId == null ? null : text(body, "photoMediaId", { max: 64 }),
  };
}

/** The parts of a profile visitors see, as one comparable value. */
const publicPart = (profile: ProfileInput): string =>
  JSON.stringify([profile.name, profile.bio, profile.website, profile.social, profile.slug, profile.showBox, profile.photoMediaId]);

const changedFields = (before: ProfileInput, after: ProfileInput): string[] =>
  (Object.keys(after) as (keyof ProfileInput)[]).filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));

/**
 * Saves `userId`'s profile. The slug is checked against everyone's address, saved or worked out from
 * a name, and the unique index stops two saves taking one address at the same moment.
 */
async function saveProfile(context: ApiContext, userId: string, audit: (fields: string[]) => string): Promise<Response> {
  const session = requireSession(context);
  const { DB } = context.env;
  const next = readProfile(asBody(await readJson(context.request, 16_000)));
  const rows = await profileRows(DB);
  const row = rows.find((candidate) => candidate.id === userId);
  if (!row) throw notFound();
  const slugs = authorSlugs(rows);
  if ([...slugs].some(([id, slug]) => id !== userId && slug === next.slug)) throw conflict(SLUG_TAKEN, { field: "slug" });
  if (next.photoMediaId && next.photoMediaId !== row.photo_media_id) {
    const photo = await photoOf(DB, next.photoMediaId);
    if (!photo || !photoFits(photo)) throw badRequest(`Use a square photo, at least ${PROFILE_LIMITS.photoMinPixels} by ${PROFILE_LIMITS.photoMinPixels} pixels.`, { field: "photo" });
  }
  const before: ProfileInput = { name: row.name, bio: row.bio, website: row.website, social: parseSocial(row.social_json), slug: slugs.get(userId) ?? "", showBox: row.author_box === 1, photoMediaId: row.photo_media_id };
  const fields = changedFields(before, next);
  if (!fields.length) return json({ ok: true });
  const recorded = publicPart(before) === publicPart(next) ? null : recordOp(DB, { kind: "profile", userId }, `profile:${randomId()}`, session.user.id);
  const photoRef = `profile:${userId}`;
  try {
    await DB.batch([
      // A photo trashed after the check above sets name to NULL, which the column refuses: that error
      // undoes the whole batch, so no reference pins a trashed file and the old photo keeps its own.
      DB.prepare("UPDATE users SET name = CASE WHEN ? IS NULL OR EXISTS (SELECT 1 FROM media WHERE id = ? AND trashed_at IS NULL) THEN ? END, bio = ?, website = ?, social_json = ?, author_slug = ?, author_box = ?, photo_media_id = ? WHERE id = ?").bind(
        next.photoMediaId,
        next.photoMediaId,
        next.name,
        next.bio,
        next.website,
        JSON.stringify(next.social),
        next.slug,
        next.showBox ? 1 : 0,
        next.photoMediaId,
        userId,
      ),
      // The photo counts as a file in use, so Media will not trash it while it is someone's photo.
      DB.prepare("DELETE FROM media_refs WHERE ref_kind = 'setting' AND ref_id = ?").bind(photoRef),
      ...(next.photoMediaId ? [DB.prepare("INSERT INTO media_refs (media_id, ref_kind, ref_id) VALUES (?, 'setting', ?) ON CONFLICT DO NOTHING").bind(next.photoMediaId, photoRef)] : []),
      ...(recorded?.statements ?? []),
      auditFor(context, { action: "profile_updated", target: audit(fields), outcome: "done" }),
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: users\.author_slug/.test(error.message)) throw conflict(SLUG_TAKEN, { field: "slug" });
    if (error instanceof Error && /NOT NULL constraint failed: users\.name/.test(error.message)) throw badRequest("That photo is not in Media.", { field: "photo" });
    throw error;
  }
  await sendJob(context.env, recorded?.jobId ?? null);
  return json({ ok: true });
}

const readMyProfile = async (context: ApiContext): Promise<Response> => json({ profile: await viewOf(context.env.DB, requireSession(context).user.id) });

const saveMyProfile = (context: ApiContext): Promise<Response> => saveProfile(context, requireSession(context).user.id, (fields) => fields.join(","));

async function readUserProfile(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  return json({ profile: await viewOf(context.env.DB, params.id ?? "") });
}

/** An owner saving someone else's profile is recorded under the owner's name, with whose profile it was. */
function saveUserProfile(context: ApiContext, params: Record<string, string>): Promise<Response> {
  requireCapability(context, "users");
  const userId = params.id ?? "";
  return saveProfile(context, userId, (fields) => `${userId}:${fields.join(",")}`);
}

export function profileRoutes(router: Router<ApiContext>): void {
  router.get("/me/profile", readMyProfile).put("/me/profile", saveMyProfile).get("/users/:id/profile", readUserProfile).put("/users/:id/profile", saveUserProfile);
}

/** A name change from PUT /me reaches visitors too, through the person's byline and author page. */
export const nameChangeOp = (db: D1Database, userId: string) => recordOp(db, { kind: "profile", userId }, `profile:${randomId()}`, userId);
