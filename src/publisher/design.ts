// Appearance work is bounded by theme assets and menus. No site-wide scans.
import { nowIso } from "../lib/time";
import { includeEntryScripts, planSite } from "../render/site";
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
  const other = await db.prepare(`SELECT 1 FROM site_ops WHERE seq > ? AND seq <= ? AND kind NOT IN ('menus','schedule','cancel_schedule')
    AND NOT (kind = 'settings' AND COALESCE(json_extract(payload_json,'$.designOnly'),0) = 1) LIMIT 1`).bind(pointer.appliedSeq, applied).first();
  return !other;
}

export async function designInput(env: Env, pointer: LivePointer, appliedSeq: number): Promise<BuildInput> {
  const [style, menus, scripts] = await Promise.all([
    readStyleInput(env),
    env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'menus'").first<string>("value_json"),
    env.DB.prepare("SELECT id FROM uploaded_themes WHERE scripts_enabled = 1 ORDER BY id").all<{id:string}>(),
  ]);
  const links = { header: [], footer: [] } as BuildInput["menus"];
  if (menus) Object.assign(links, JSON.parse(menus));
  else {
    const stored = await env.DB.prepare("SELECT location, items_json FROM menus").all<{ location: "header" | "footer"; items_json: string }>();
    for (const row of stored.results) links[row.location] = JSON.parse(row.items_json);
  }
  return { ...style, origin: pointer.origin ?? env.SITE_ORIGIN, builtAt: nowIso(), adminPath: pointer.adminPath, appliedSeq,
    menus: links, entries: [], media: {}, redirects: [], uploadedThemeScripts: scripts.results.map((row) => row.id), turnstileSiteKey: env.TURNSTILE_SITE_KEY };
}

/** Preview and Save use exactly the same immutable assets. */
export async function prepareDesign(env: Env, input: BuildInput, memory: DrawnMemory, objects: ObjectStore, check: () => void, stop: () => boolean): Promise<Design | null> {
  const plan = await planSite(input, assetLoader(env), {
    texts: { factsOf: () => null, keepFacts: () => {}, hasText: () => true },
    assetPathOf: (source) => memory.assetPathOf(source),
    keepAssetPath: (source, path) => memory.keepAssetPath(source, path),
    videos: NO_VIDEOS,
  });
  await includeEntryScripts(plan.files);
  const assets: Design["assets"] = {};
  const files = [...plan.files].filter(([, file]) => file.immutable);
  let written = false;
  await eachAtOnce(files, async ([path, file]) => {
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
  }, () => written && stop());
  if (Object.keys(assets).length !== files.length) return null;
  return { ...plan.design, assets, input: presentation(input) };
}

export async function storeDesign(env: Env, versionId: string, contentId: string, design: Design) {
  const { changes: _changes, ...stored } = design;
  const options = { httpMetadata: { contentType: "application/json" } };
  await Promise.all([
    env.MEDIA.put(buildInputKey(versionId), JSON.stringify({ contentId, overrides: design.input, directory: design.directory }), options),
    env.MEDIA.put(versionListKey(versionId), JSON.stringify({ contentId, design: stored }), options),
  ]);
  await env.DB.prepare("UPDATE site_versions SET content_id = ?, publications_recorded = 1 WHERE id = ? AND status = 'building'").bind(contentId, versionId).run();
}
