// This site's own resources, passed to the Worker as KAKU_RESOURCES so the Dashboard's Cloudflare
// usage counts only this site (src/lib/cloudflare-usage.ts). Bindings do not expose names or IDs,
// so `npm run deploy` and the installer read them here: the Worker name, D1 database ID and R2
// bucket from the Wrangler configuration, and each queue's ID from `wrangler queues info`.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseJsonc } from "./deploy-config.mjs";

const shell = process.platform === "win32";
const QUEUE_ID = /^Queue ID:\s*([0-9a-f]{32})\s*$/m;

/** The queue's ID, or null when Wrangler cannot say (no sign-in, a queue not made yet). */
function queueId(name, configPath) {
  const { status, stdout } = spawnSync("npx", ["wrangler", "queues", "info", name, "--config", configPath], { encoding: "utf8", shell });
  return status === 0 ? (QUEUE_ID.exec(stdout ?? "")?.[1] ?? null) : null;
}

/** R2's analytics name a bucket in a jurisdiction with the jurisdiction first: eu_media. */
const bucketName = (bucket) => (bucket?.bucket_name ? (bucket.jurisdiction ? `${bucket.jurisdiction}_${bucket.bucket_name}` : bucket.bucket_name) : undefined);

/**
 * The deploy arguments that set KAKU_RESOURCES, or none when a resource cannot be read. Without them
 * the panel asks for a deploy through `npm run deploy` rather than counting other Workers' usage.
 */
export function siteResourcesArgs(configPath, workerName) {
  const config = parseJsonc(readFileSync(configPath, "utf8"));
  const database = (config.d1_databases ?? []).find((one) => one.binding === "DB");
  const bucket = (config.r2_buckets ?? []).find((one) => one.binding === "MEDIA");
  const queueNames = [...new Set((config.queues?.producers ?? []).map((one) => one.queue))];
  const queueIds = queueNames.map((name) => queueId(name, configPath));
  const resources = { worker: workerName ?? config.name, databaseId: database?.database_id, bucket: bucketName(bucket), queueIds };
  if (!resources.worker || !resources.databaseId || !resources.bucket || queueIds.length === 0 || queueIds.includes(null)) {
    console.warn("\nThe Dashboard's Cloudflare usage panel stays off: this site's database, bucket or queue IDs could not be read.");
    return [];
  }
  // base64url, so no shell (cmd.exe on Windows runs these with shell: true) can strip JSON's quotes.
  return ["--var", `KAKU_RESOURCES:${Buffer.from(JSON.stringify(resources)).toString("base64url")}`];
}
