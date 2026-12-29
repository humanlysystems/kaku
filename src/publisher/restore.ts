// What Make live writes to the admin's own copies. The published state takes the site version's settings and
// menus when the operation is applied (state.ts); these statements put the same ones in the rows that
// Settings, Appearance and Menus read and save, in the batch that records the operation. A save made after
// it starts from what visitors see, so it changes only what the person changed.
//
// Left as they are now, as in restoredSettings: privacy, analytics, the spam checks, translation, the AI
// model, who gets the messages, and everything in the security group with the admin address.

import { isUnderPath } from "../lib/paths";
import { supportPageName, type SupportLink } from "../db/settings";
import { fontsInUse } from "../fonts/fonts";
import { nowIso } from "../lib/time";
import type { BuildInput, PublicSupportLink } from "../render/input";
import type { ThemeBundle } from "../theme-format/compile";
import type { ThemeScript } from "../theme-upload/check";
import { bundleKey, fileKey, parseUploadedThemeKey, type UploadedThemeRef, versionFolder } from "../theme-upload/keys";
import { VERSION_COLUMNS } from "../theme-upload/store";
import type { Guard } from "./ops";
import { projectPositions } from "./state";

/** The groups a site version holds whole. Email and integrations publish parts of theirs. */
const WHOLE_GROUPS = ["general", "reading", "seo", "appearance"] as const;

const ownSupportLink = (link: PublicSupportLink): SupportLink => ({ ...link, username: supportPageName(link.provider, link.url), enabled: true });

/** The settings and menus of `input`, written while `guard` holds. */
function settingsStatements(db: D1Database, input: BuildInput, userId: string, guard: Guard): D1PreparedStatement[] {
  const now = nowIso();
  const whole = WHOLE_GROUPS.map((group) =>
    db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE ${guard.sql}
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(group, JSON.stringify(input.settings[group]), now, userId, ...guard.binds),
  );
  // One statement reads and writes the row, so a save of the rest of the group at the same moment is kept.
  const part = (group: "email" | "integrations", field: string, value: unknown) =>
    db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at, updated_by) SELECT ?, json_set('{}', ?, json(?)), ?, ? WHERE ${guard.sql}
         ON CONFLICT (key) DO UPDATE SET value_json = json_set(settings.value_json, ?, json(?)), updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(group, `$.${field}`, JSON.stringify(value), now, userId, ...guard.binds, `$.${field}`, JSON.stringify(value));
  const { email, integrations } = input.settings;
  return [
    ...whole,
    ...(email ? [part("email", "contactForm", email.contactForm)] : []),
    ...(integrations ? [part("integrations", "newsletter", integrations.newsletter === true)] : []),
    ...(integrations?.support ? [part("integrations", "support", ownSupportLink(integrations.support))] : []),
    // The version showed no button: the link itself stays in Integrations, switched off.
    ...(integrations && !integrations.support
      ? [db.prepare(`UPDATE settings SET value_json = json_set(value_json, '$.support.enabled', json('false')) WHERE key = 'integrations' AND json_type(value_json, '$.support') = 'object' AND ${guard.sql}`).bind(...guard.binds)]
      : []),
    ...(["header", "footer"] as const).map((location) =>
      db
        .prepare(
          `INSERT INTO menus (location, items_json, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE ${guard.sql}
           ON CONFLICT (location) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(location, JSON.stringify(input.menus[location]), now, userId, ...guard.binds),
    ),
  ];
}

/**
 * Puts the uploaded fonts the version is drawn in back in Your fonts, or no later appearance save could name
 * them. Their files are kept with the version. A font uploaded since under the same name stays in the list; the
 * site shows the version's own file until another font is chosen (RESTORED_FONTS_KEY in state.ts).
 */
function fontStatements(db: D1Database, input: BuildInput, userId: string, guard: Guard): D1PreparedStatement[] {
  return fontsInUse(input.fonts ?? [], input.settings.appearance).flatMap((font) => [
    db
      .prepare(`INSERT INTO fonts (id, family, styles_json, bytes, uploaded_by, uploaded_at) SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM fonts WHERE id = ? OR family = ? COLLATE NOCASE) AND ${guard.sql}`)
      .bind(font.id, font.family, JSON.stringify(font.styles), font.bytes, userId, nowIso(), font.id, font.family, ...guard.binds),
    db.prepare("DELETE FROM removed_fonts WHERE id = ? AND EXISTS (SELECT 1 FROM fonts WHERE id = ?)").bind(font.id, font.id),
  ]);
}

interface KeptThemeFiles {
  bundle: ThemeBundle;
  scripts: ThemeScript[];
  hasScreenshot: boolean;
  fileCount: number;
  bytes: number;
}

/** What a deleted theme's version still has in R2, where it stays while a kept site version uses it. */
async function keptThemeFiles(env: Env, ref: UploadedThemeRef): Promise<KeptThemeFiles | null> {
  const stored = await env.MEDIA.get(bundleKey(ref));
  if (!stored) return null;
  const bundle = (await stored.json()) as ThemeBundle;
  const sizes = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix: `${versionFolder(ref)}files/`, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) sizes.set(object.key, object.size);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return {
    bundle,
    scripts: bundle.scripts.map((path) => ({ path, bytes: sizes.get(fileKey(ref, `assets/${path}`)) ?? 0 })),
    hasScreenshot: sizes.has(fileKey(ref, "screenshot.png")),
    fileCount: sizes.size,
    bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0),
  };
}

/**
 * Makes the version of an uploaded theme that the site version uses its theme's current one, and puts a
 * deleted theme back in My themes, or Appearance could not save the theme the site shows. Another version's
 * scripts are other code, so they are off until the owner turns them on, as after a roll-back.
 */
async function themeStatements(env: Env, input: BuildInput, userId: string, guard: Guard): Promise<D1PreparedStatement[]> {
  const ref = parseUploadedThemeKey(input.settings.appearance.theme);
  if (!ref) return [];
  const db = env.DB;
  const installed = await db.prepare("SELECT 1 FROM uploaded_theme_versions WHERE id = ? AND theme_id = ?").bind(ref.versionId, ref.themeId).first();
  if (installed) {
    return [
      db
        .prepare(`UPDATE uploaded_themes SET scripts_enabled = CASE WHEN current_version_id = ? THEN scripts_enabled ELSE 0 END, current_version_id = ? WHERE id = ? AND ${guard.sql}`)
        .bind(ref.versionId, ref.versionId, ref.themeId, ...guard.binds),
    ];
  }
  const files = await keptThemeFiles(env, ref);
  if (!files) return [];
  const { manifest } = files.bundle;
  const now = nowIso();
  return [
    db
      .prepare(`INSERT INTO uploaded_theme_versions (${VERSION_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'installed', ?, ? WHERE ${guard.sql} ON CONFLICT (id) DO NOTHING`)
      .bind(ref.versionId, ref.themeId, manifest.name, manifest.version, JSON.stringify(manifest), JSON.stringify(files.scripts), files.hasScreenshot ? 1 : 0, files.fileCount, files.bytes, userId, now, ...guard.binds),
    // Another theme can have taken the name since; both stay, told apart by the version.
    db
      .prepare(
        `INSERT INTO uploaded_themes (id, name, current_version_id, scripts_enabled, created_by, created_at)
         SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM uploaded_themes WHERE name = ? COLLATE NOCASE) THEN ? ELSE ? END, ?, 0, ?, ? WHERE ${guard.sql}
         ON CONFLICT (id) DO UPDATE SET current_version_id = excluded.current_version_id, scripts_enabled = 0`,
      )
      .bind(ref.themeId, manifest.name, `${manifest.name} (${manifest.version}, ${ref.versionId.slice(0, 6)})`, manifest.name, ref.versionId, userId, now, ...guard.binds),
    db.prepare("DELETE FROM removed_theme_versions WHERE id = ? AND EXISTS (SELECT 1 FROM uploaded_theme_versions WHERE id = ?)").bind(ref.versionId, ref.versionId),
  ];
}

/** Puts the version's projects back in its order. A project the version does not show keeps its place. */
const orderStatement = (db: D1Database, input: BuildInput, guard: Guard): D1PreparedStatement =>
  db.prepare(`UPDATE entries SET menu_order = place.value FROM json_each(?) place WHERE entries.id = place.key AND ${guard.sql}`).bind(JSON.stringify(projectPositions(input.entries)), ...guard.binds);

/** Every statement that brings the admin's copies in line with the site version `input` was read from. */
export async function restoreAdminStatements(env: Env, input: BuildInput, userId: string, guard: Guard): Promise<D1PreparedStatement[]> {
  return [orderStatement(env.DB, input, guard), ...settingsStatements(env.DB, input, userId, guard), ...fontStatements(env.DB, input, userId, guard), ...(await themeStatements(env, input, userId, guard))];
}

/** A section address of the site version that something else has now, and what has it. */
export interface TakenSection {
  path: string;
  by: "admin" | "entry" | "redirect";
}

/**
 * The first of the version's sections whose address is in use now by the admin, by an entry's working copy or by
 * a redirect added by hand. With the section back, one of the two would answer nothing.
 */
export async function takenSection(db: D1Database, input: BuildInput, adminPath: string): Promise<TakenSection | null> {
  const paths = input.settings.reading.sections.map((section) => section.path);
  const underAdmin = paths.find((path) => isUnderPath(path, adminPath));
  if (underAdmin) return { path: underAdmin, by: "admin" };
  const owner = await db
    .prepare(
      `SELECT o.path, o.owner_kind FROM path_owners o WHERE o.path IN (SELECT value FROM json_each(?))
         AND (o.owner_kind = 'redirect' OR EXISTS (SELECT 1 FROM path_holds h WHERE h.path = o.path AND h.holder_kind = 'working')) LIMIT 1`,
    )
    .bind(JSON.stringify(paths))
    .first<{ path: string; owner_kind: string }>();
  return owner ? { path: owner.path, by: owner.owner_kind === "redirect" ? "redirect" : "entry" } : null;
}
