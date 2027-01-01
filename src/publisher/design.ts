import { beginWork } from "../lib/workload";
// Appearance work is bounded by theme assets and menus. No site-wide scans.
import { homeShowsOf } from "../db/settings";
import { sha256Hex } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { planDesign } from "../render/site";
import type { BuildInput } from "../render/input";
import { assetLoader, readStyleInput } from "./build";
import { eachAtOnce, type ObjectStore } from "./draw";
import { listedAs, type DrawnMemory } from "./drawn";
import type { LivePointer } from "./pointer";
import { presentation, type Design } from "./snapshot";
import { buildInputKey, versionListKey } from "./version";
import { NO_VIDEOS } from "../render/videos";
import { RENDERER_REVISION } from "../../themes/revision.generated";

export async function designOnly(db: D1Database, pointer: LivePointer, applied: number): Promise<boolean> {
  if (!pointer.contentId || pointer.appliedSeq === undefined || pointer.appliedSeq >= applied || pointer.drawnBy !== RENDERER_REVISION) return false;
  // Include operations applied in an earlier alarm, even if that build failed or yielded.
  const other = await db
    .prepare(
      `SELECT 1 FROM site_ops WHERE seq > ? AND seq <= ? AND kind NOT IN ('menus','schedule','cancel_schedule')
    AND NOT (kind = 'settings' AND COALESCE(json_extract(payload_json,'$.designOnly'),0) = 1) LIMIT 1`,
    )
    .bind(pointer.appliedSeq, applied)
    .first();
  return !other;
}

export async function designInput(env: Env, pointer: LivePointer, appliedSeq: number): Promise<BuildInput> {
  const [style, menus, scripts] = await Promise.all([
    readStyleInput(env, false),
    env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'menus'").first<string>("value_json"),
    env.DB.prepare("SELECT id FROM uploaded_themes WHERE scripts_enabled = 1 ORDER BY id").all<{ id: string }>(),
  ]);
  const links = { header: [], footer: [] } as BuildInput["menus"];
  if (menus) Object.assign(links, JSON.parse(menus));
  else {
    const stored = await env.DB.prepare("SELECT location, items_json FROM menus").all<{ location: "header" | "footer"; items_json: string }>();
    for (const row of stored.results) links[row.location] = JSON.parse(row.items_json);
  }
  return {
    ...style,
    origin: pointer.origin ?? env.SITE_ORIGIN,
    builtAt: nowIso(),
    adminPath: pointer.adminPath,
    appliedSeq,
    menus: links,
    entries: [],
    media: {},
    redirects: [],
    uploadedThemeScripts: scripts.results.map((row) => row.id),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
  };
}

// Store the completed immutable references only. Never persist draft text,
// request objects or a second copy of a version's directory in this slot.
export interface PreparedDesign {
  assets: Design["assets"];
  stylesheets: string[];
  assetUrls: Design["assetUrls"];
  signature: string;
  validated?: string;
  expires: number;
}

export function assetInputs(p: Design["input"]) {
  const { appearance, reading, integrations, privacy } = p.settings;
  return JSON.stringify([RENDERER_REVISION, appearance, p.fonts, p.uploadedThemeScripts,
    !!reading.sharing?.enabled, reading.search, !!(integrations?.googleAnalyticsId || privacy?.cookieNotice)]);
}

// D1 and the preview API can serialise equivalent records in different
// property orders. Array order (including links and sections) is significant.
function ordered(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, (value as Record<string, unknown>)[k]]));
}

export function validationKey(pointer: LivePointer, input: BuildInput) {
  // The immutable version identifies the content and its exact overlay.
  // Time and queue position belong to the new save, never to the preview.
  // Publishing materialises the implicit home choice and stamps the
  // policy page. Neither changes the homepage that validateDesign draws.
  const { reading, privacy, ...settings } = input.settings;
  return sha256Hex(JSON.stringify([RENDERER_REVISION, pointer.versionId, pointer.contentId,
    input.origin, input.adminPath, settings, { ...reading, homeShows: homeShowsOf(reading) },
    { ...privacy, updatedAt: undefined }, input.menus, input.fonts,
    input.uploadedThemeScripts, input.turnstileSiteKey], ordered));
}

export async function preparedFor(saved: PreparedDesign | undefined, input: BuildInput, memory: DrawnMemory): Promise<Design | null> {
  if (!saved || saved.expires <= Date.now() || saved.signature !== await sha256Hex(assetInputs(presentation(input)))) return null;
  // A sweep or missing-object report can invalidate a prepared reference.
  for (const [path, file] of Object.entries(saved.assets)) {
    if (memory.keyOf("asset:" + path, () => "") !== file.key) return null;
  }
  const { stylesheets, assetUrls, assets } = saved;
  return { stylesheets, assetUrls, assets, input: presentation(input) } satisfies Design;
}

/** Preview and Save use exactly the same immutable assets. */
export async function prepareDesign(
  env: Env,
  input: BuildInput,
  memory: DrawnMemory,
  objects: ObjectStore,
  check: () => void,
  stop: () => boolean,
  speculative = false,
): Promise<Design | null> {
  const endWork = beginWork("prepare");
  try {
    const plan = await planDesign(input, assetLoader(env), {
      texts: { factsOf: () => null, keepFacts: () => {}, hasText: () => true },
      assetPathOf: (source) => memory.assetPathOf(source),
      keepAssetPath: (source, path) => memory.keepAssetPath(source, path),
      videos: NO_VIDEOS,
    });
    const assets: Design["assets"] = {};
    const files = [...plan.files].filter(([, file]) => file.immutable);
    let written = false;
    await eachAtOnce(
      files,
      async ([path, file]) => {
        const fingerprint = "asset:" + path;
        let key = memory.keyOf(fingerprint, () => "");
        if (!key) {
          const body = await file.draw();
          key = await objects.put(typeof body === "string" ? new TextEncoder().encode(body) : body, file.contentType);
          check();
          memory.keepKey(fingerprint, key);
          written = true;
        }
        assets[path] = listedAs(file, key);
      },
      () => written && stop(),
      speculative ? 1 : undefined,
    );
    if (Object.keys(assets).length !== files.length) return null;
    return { ...plan.design, assets, input: presentation(input) };
  } finally { endWork?.(); }
}

export async function storeDesign(env: Env, versionId: string, contentId: string, design: Design) {
  const { changes: _changes, ...stored } = design;
  const options = { httpMetadata: { contentType: "application/json" } };
  await Promise.all([
    env.MEDIA.put(buildInputKey(versionId), JSON.stringify({ contentId, overrides: design.input, directory: design.directory }), options),
    env.MEDIA.put(versionListKey(versionId), JSON.stringify({ contentId, design: stored }), options),
  ]);
  await env.DB.prepare("UPDATE site_versions SET content_id = ?, publications_recorded = 1 WHERE id = ? AND status = 'building'")
    .bind(contentId, versionId)
    .run();
}
