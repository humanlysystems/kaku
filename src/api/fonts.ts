// Appearance › Style › Your fonts, for owners and editors (AppearanceStyleText and
// AppearanceStyleFontUpload mockups): list, upload and remove fonts. A family is a name and up to three
// WOFF2 files; regular is required. Each file is checked here before it is stored, whatever the browser
// said about it.

import type { ApiContext } from "./context";
import { auditFor, requireCapability, requireStillSignedIn } from "./context";
import { FONT_LIMITS } from "../config";
import { holdSettings, replaceSettingsStatement, type SettingsGroups, settingsUnchangedStatement } from "../db/settings";
import { DEVICE_FONTS, KAKU_FONTS } from "../fonts/catalogue";
import { checkFamilyName, checkWoff2, FONT_STYLES, FontError, type FontStyle, fontFamiliesOf, fontKey, type UploadedFont } from "../fonts/fonts";
import { randomId } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { rateLimit } from "../limiter";
import { MediaError } from "../media/sniff";
import { readCapped } from "../media/store";
import { sendJob } from "../publisher/ops";
import { settingsChange } from "../publisher/site-changes";
import { badRequest, conflict, json, notFound, tooMany } from "../http/respond";
import type { Router } from "../http/router";
import { fitStyles } from "../render/theme-style";
import { manifestForKey } from "../theme-upload/store";

/** Three files and the form's own fields and boundaries. */
const UPLOAD_BODY_BYTES = FONT_LIMITS.fileBytes * FONT_STYLES.length + 16 * 1024;

const STYLE_LABEL: Record<FontStyle, string> = { regular: "regular", italic: "italic", bold: "bold" };

interface FontRow {
  id: string;
  family: string;
  styles_json: string;
  bytes: number;
}

const present = (row: FontRow): UploadedFont => ({ id: row.id, family: row.family, styles: JSON.parse(row.styles_json) as FontStyle[], bytes: row.bytes });

async function listFonts(context: ApiContext): Promise<Response> {
  requireCapability(context, "menus_theme");
  const { results } = await context.env.DB.prepare("SELECT id, family, styles_json, bytes FROM fonts ORDER BY family COLLATE NOCASE").all<FontRow>();
  return json({ fonts: results.map(present), limits: { fileBytes: FONT_LIMITS.fileBytes, families: FONT_LIMITS.families } });
}

/** The names of the fonts Kaku ships: an uploaded family may not take one, so a menu never lists a name twice. */
const kakuFontNames = (): Set<string> => new Set([...Object.keys(KAKU_FONTS), ...DEVICE_FONTS].map((name) => name.toLowerCase()));

/** The form's files, each checked. Regular is required; a missing or empty italic or bold is simply not there. */
async function readFiles(form: FormData): Promise<Map<FontStyle, Uint8Array>> {
  const files = new Map<FontStyle, Uint8Array>();
  for (const style of FONT_STYLES) {
    const sent = form.get(style);
    if (sent === null || typeof sent === "string" || sent.size === 0) continue;
    const bytes = new Uint8Array(await sent.arrayBuffer());
    checkWoff2(bytes, STYLE_LABEL[style]);
    files.set(style, bytes);
  }
  if (!files.has("regular")) throw new FontError("Choose the regular file. It is the one every font needs.", "files");
  return files;
}

async function uploadFont(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  if (!(await rateLimit(context.env, "upload", [{ ip: context.ip }, { email: session.user.email }]))) throw tooMany();
  const declared = Number(context.request.headers.get("Content-Length") ?? "0");
  if (declared > UPLOAD_BODY_BYTES) throw badRequest(`Each font file may be at most ${FONT_LIMITS.fileBytes / 1024 / 1024} MB.`);
  const contentType = context.request.headers.get("Content-Type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) throw badRequest("Send the font as a form with its files.");
  const bytes = await readCapped(context.request.body, UPLOAD_BODY_BYTES, context.request.headers.get("Content-Length")).catch((error: unknown) => {
    throw error instanceof MediaError ? badRequest(`Each font file may be at most ${FONT_LIMITS.fileBytes / 1024 / 1024} MB.`) : error;
  });
  await requireStillSignedIn(context);
  requireCapability(context, "menus_theme");
  let family: string;
  let files: Map<FontStyle, Uint8Array>;
  try {
    const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
    family = checkFamilyName(form.get("family"));
    files = await readFiles(form);
  } catch (error) {
    if (error instanceof FontError) throw badRequest(error.message, { field: error.field });
    if (error instanceof TypeError) throw badRequest("The upload could not be read as a form.");
    throw error;
  }
  if (kakuFontNames().has(family.toLowerCase())) throw badRequest(`${family} is the name of a theme’s own font. Give yours another name.`, { field: "family" });
  const id = randomId();
  const styles = FONT_STYLES.filter((style) => files.has(style));
  const total = [...files.values()].reduce((sum, file) => sum + file.byteLength, 0);
  const keys = styles.map((style) => fontKey(id, style));
  // The files go to R2 first, then the row and its audit entry in one batch, as media uploads do.
  // Whatever stops the row being written (a refusal, or an R2 or D1 error) deletes the files again.
  let stored = false;
  try {
    for (const [style, file] of files) await context.env.MEDIA.put(fontKey(id, style), file, { httpMetadata: { contentType: "font/woff2" } });
    const [inserted] = await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT INTO fonts (id, family, styles_json, bytes, uploaded_by, uploaded_at)
         SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM fonts) < ? AND NOT EXISTS (SELECT 1 FROM fonts WHERE family = ? COLLATE NOCASE)
         RETURNING id`,
      ).bind(id, family, JSON.stringify(styles), total, session.user.id, nowIso(), FONT_LIMITS.families, family),
      auditFor(context, { action: "font_uploaded", target: id, outcome: "done" }, { sql: "EXISTS (SELECT 1 FROM fonts WHERE id = ?)", bindings: [id] }),
    ]);
    stored = (inserted?.results.length ?? 0) > 0;
  } finally {
    if (!stored) await deleteFontFiles(context.env, keys);
  }
  if (!stored) {
    const count = await context.env.DB.prepare("SELECT COUNT(*) AS count FROM fonts").first<{ count: number }>();
    if ((count?.count ?? 0) >= FONT_LIMITS.families) throw conflict(`A site keeps at most ${FONT_LIMITS.families} uploaded fonts. Remove one first.`);
    throw badRequest(`You already have a font called ${family}.`, { field: "family" });
  }
  return json({ font: { id, family, styles, bytes: total } satisfies UploadedFont }, 201);
}

/**
 * Deletes the files of an upload that was not stored. A failure here is logged and not thrown, so the
 * error that stopped the upload is the one the person sees; the files are then unlisted bytes in R2.
 */
async function deleteFontFiles(env: Env, keys: string[]): Promise<void> {
  try {
    await env.MEDIA.delete(keys);
  } catch (error) {
    console.error(JSON.stringify({ event: "font_files_left", keys, message: error instanceof Error ? error.message : String(error) }));
  }
}

/**
 * Removes a font. A menu or part that uses it goes back to the theme's font in the same save, published like
 * any Style change (AppearanceStyleText mockup: "Removing a font that is in use switches that menu
 * back to the theme's font"). The files stay in R2 while a kept site version was built with the
 * font, so making that version live draws it as it was; the Publisher's clean-up deletes them after
 * (removed_fonts, src/publisher/publisher.ts).
 */
async function removeFont(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "menus_theme");
  const font = await context.env.DB.prepare("SELECT id, family, styles_json, bytes FROM fonts WHERE id = ?").bind(params.id ?? "").first<FontRow>();
  if (!font) throw notFound();
  const held = await holdSettings(context.env.DB, "appearance");
  const manifest = await manifestForKey(context.env.DB, held.value.theme);
  const { styles, ...rest } = held.value;
  const fitted = fitStyles(styles, manifest.style, (family) => family !== font.family);
  const next: SettingsGroups["appearance"] = {
    ...rest,
    headingFont: rest.headingFont === font.family ? manifest.fonts.heading[0]! : rest.headingFont,
    bodyFont: rest.bodyFont === font.family ? manifest.fonts.body[0]! : rest.bodyFont,
    ...(fitted ? { styles: fitted } : {}),
  };
  const inUse = fontFamiliesOf(held.value).includes(font.family);
  const change = inUse ? await settingsChange(context.env.DB, "appearance", next, session.user.id) : { statements: [], jobId: null };
  await context.env.DB.batch([
    // Either statement refuses the batch when the appearance changed since it was read, so a save that
    // picks this font after the read cannot be followed by the delete.
    inUse ? replaceSettingsStatement(context.env.DB, "appearance", held.stored, next, session.user.id) : settingsUnchangedStatement(context.env.DB, "appearance", held.stored),
    ...change.statements,
    context.env.DB.prepare("DELETE FROM fonts WHERE id = ?").bind(font.id),
    context.env.DB.prepare("INSERT INTO removed_fonts (id, styles_json, removed_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING").bind(font.id, font.styles_json, nowIso()),
    auditFor(context, { action: "font_removed", target: font.id, outcome: "done" }),
  ]);
  await sendJob(context.env, change.jobId);
  return json({ removed: font.id, appearance: next });
}

export function fontRoutes(router: Router<ApiContext>): void {
  router.get("/appearance/fonts", listFonts);
  router.post("/appearance/fonts", uploadFont);
  router.delete("/appearance/fonts/:id", removeFont);
}
