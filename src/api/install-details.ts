// Read-only facts for owners: "About this install" on Settings › General and the "This month" card
// on Settings › Email. Both only count rows; neither changes anything.
//
// The Cloudflare account's name or id is not shown: a Worker learns it only through the Cloudflare
// API with a token that may read it, which Kaku does not ask for. The card shows the host the Worker answers on instead.

import { version as KAKU_VERSION } from "../../package.json";
import { type ApiContext, requireCapability } from "./context";
import { readSettings } from "../db/settings";
import { json } from "../http/respond";
import type { Router } from "../http/router";
import { monthKey, monthStartIso } from "../lib/month";
import { sentMailCountName } from "../mail/outbox";

/**
 * The database's size in bytes. D1 reports it with every result (meta.size_after); SQLite's page
 * count times page size is the fallback where a runtime leaves that out. Null when neither answers.
 */
async function databaseBytes(db: D1Database): Promise<number | null> {
  try {
    const result = await db.prepare("SELECT 1").run();
    if (typeof result.meta.size_after === "number" && result.meta.size_after > 0) return result.meta.size_after;
  } catch {
    // Fall through to the pragma.
  }
  try {
    const pages = await db.prepare("PRAGMA page_count").first<{ page_count: number }>();
    const size = await db.prepare("PRAGMA page_size").first<{ page_size: number }>();
    return pages && size ? pages.page_count * size.page_size : null;
  } catch {
    return null;
  }
}

export interface InstallDetails {
  version: string;
  siteHost: string;
  databaseBytes: number | null;
  /** Uploaded originals, trash included, since trashed files still take storage until they are purged. */
  media: { files: number; bytes: number };
  /** Site versions that went live and are still kept for Make live. */
  siteVersions: number;
}

async function aboutInstall(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const { DB } = context.env;
  const [media, versions] = await DB.batch<{ files: number; bytes: number | null } | { n: number }>([
    DB.prepare("SELECT COUNT(*) AS files, SUM(bytes) AS bytes FROM media"),
    DB.prepare("SELECT COUNT(*) AS n FROM site_versions WHERE status IN ('live', 'replaced')"),
  ]);
  const mediaRow = media?.results[0] as { files: number; bytes: number | null } | undefined;
  const details: InstallDetails = {
    version: KAKU_VERSION,
    siteHost: context.env.SITE_HOST,
    databaseBytes: await databaseBytes(DB),
    media: { files: Number(mediaRow?.files ?? 0), bytes: Number(mediaRow?.bytes ?? 0) },
    siteVersions: Number((versions?.results[0] as { n: number } | undefined)?.n ?? 0),
  };
  return json(details);
}

export interface MonthCounts {
  /** "2026-12", in the site's time zone. */
  month: string;
  messages: number;
  spam: number;
  codesSent: number;
}

/**
 * This calendar month, in the site's time zone: contact messages received (spam included), how many
 * of those are marked spam, and sign-in codes sent. Messages someone has deleted are no longer counted.
 */
async function emailThisMonth(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  const { DB } = context.env;
  const { timeZone } = await readSettings(DB, "general");
  const month = monthKey(timeZone);
  const [messages, codes] = await DB.batch<{ total: number; spam: number | null } | { count: number }>([
    DB.prepare("SELECT COUNT(*) AS total, SUM(status = 'spam') AS spam FROM messages WHERE created_at >= ?").bind(monthStartIso(timeZone)),
    DB.prepare("SELECT count FROM monthly_counts WHERE month = ? AND name = ?").bind(month, sentMailCountName("sign_in_code")),
  ]);
  const messageRow = messages?.results[0] as { total: number; spam: number | null } | undefined;
  const counts: MonthCounts = {
    month,
    messages: Number(messageRow?.total ?? 0),
    spam: Number(messageRow?.spam ?? 0),
    codesSent: Number((codes?.results[0] as { count: number } | undefined)?.count ?? 0),
  };
  return json(counts);
}

export function installDetailsRoutes(router: Router<ApiContext>): void {
  router.get("/about", aboutInstall);
  router.get("/email/this-month", emailThisMonth);
}
