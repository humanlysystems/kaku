// The trash routes of posts, notes, pages and projects: move there, take out, delete for good and empty. Someone may
// do each of these to the entries they may edit. The list is a filter of the entry list (src/api/entries.ts).

import { can } from "../auth/permissions";
import { getEntry } from "../content/entries";
import { menusLinkingTo } from "../content/menu-links";
import { deleteForGood, getTrashed, moveToTrash, takeFromTrash, type TrashedEntry, type TrashStep } from "../content/trash";
import { conflict, json, notFound, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { asBody, oneOf } from "../http/validate";
import { nowIso } from "../lib/time";
import { sendJobAndWait } from "../publisher/ops";
import { auditFor, requestMeta, requireCapability, type ApiContext } from "./context";
import { assertMayEdit, assertTypeAllowed, ENTRY_TYPES } from "./entries";
import { limitPublishing } from "./publish";

const BODY_LIMIT = 1_000;

async function actorFor(context: ApiContext) {
  const { user } = requireCapability(context, "write_own");
  // Each of these can start a site build.
  await limitPublishing(context, user.email);
  return { userId: user.id, userName: user.name, ...requestMeta(context) };
}

async function loadTrashed(context: ApiContext, id: string | undefined): Promise<TrashedEntry> {
  const session = requireCapability(context, "write_own");
  const entry = id ? await getTrashed(context.env.DB, id) : null;
  if (!entry) throw notFound();
  assertMayEdit(session, entry);
  return entry;
}

function done(step: TrashStep): NonNullable<TrashStep> {
  if (!step) throw conflict("Someone changed this just now. Try again.", { code: "stale_version" });
  return step;
}

async function moveRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const entry = params.id ? await getEntry(context.env.DB, params.id) : null;
  if (!entry) throw notFound();
  assertMayEdit(session, entry);
  const { DB, SITE_ORIGIN } = context.env;
  const { status, jobId } = done(await moveToTrash(DB, entry, await actorFor(context)));
  // `entry` is as it was before the move, with the copy visitors had.
  const [live, linkedFrom] = await Promise.all([sendJobAndWait(context.env, jobId), menusLinkingTo(DB, entry, SITE_ORIGIN)]);
  return json({ was: status, live, linkedFrom });
}

/** Restore, and with `undo` the Undo of a move made just now. */
async function takeOutRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const entry = await loadTrashed(context, params.id);
  const { undo } = asBody(await readJson(context.request, BODY_LIMIT));
  const { status, jobId } = done(await takeFromTrash(context.env.DB, entry, await actorFor(context), context.adminPath, undo === true));
  return json({ status, live: await sendJobAndWait(context.env, jobId) });
}

async function deleteRoute(context: ApiContext, params: Record<string, string>): Promise<Response> {
  const entry = await loadTrashed(context, params.id);
  await deleteForGood(context.env.DB, { sql: "id = ?", binds: [entry.id] });
  await auditFor(context, { action: "entry_purged", target: entry.id, outcome: "done" }).run();
  return json({ ok: true });
}

/** Empties the trash of one kind. `until` is the newest move the person was shown: what came after it stays. */
async function emptyRoute(context: ApiContext): Promise<Response> {
  const session = requireCapability(context, "write_own");
  const params = context.url.searchParams;
  const type = oneOf({ type: params.get("type") }, "type", ENTRY_TYPES);
  assertTypeAllowed(session, type);
  const isEditor = can(session.user.role, "edit_others");
  const deleted = await deleteForGood(context.env.DB, {
    sql: `type = ? AND deleted_at <= ?${isEditor ? "" : " AND created_by = ?"}`,
    binds: [type, (params.get("until") ?? nowIso()).slice(0, 40), ...(isEditor ? [] : [session.user.id])],
  });
  await auditFor(context, { action: "trash_emptied", target: type, outcome: "done" }).run();
  return json({ deleted });
}

export function trashRoutes(router: Router<ApiContext>): void {
  // Before /entries/:id, which matches it too.
  router.delete("/entries/trash", emptyRoute);
  router.delete("/entries/:id", moveRoute);
  router.post("/entries/:id/untrash", takeOutRoute);
  router.delete("/entries/:id/trash", deleteRoute);
}
