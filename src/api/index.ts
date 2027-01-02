// The admin API under <admin>/api. Every request is checked for its origin when it changes data,
// for a session unless the route is a sign-in step, and for a pending passkey setup.

import { accountRoutes, PASSKEY_SETUP_ROUTES, PUBLIC_ACCOUNT_ROUTES } from "./account";
import { authRoutes, PUBLIC_API_ROUTES } from "./auth";
import { entryRoutes, SAVE_BODY_BYTES } from "./entries";
import { mediaRoutes } from "./media";
import { settingsRoutes } from "./settings";
import { fontRoutes } from "./fonts";
import { themeRoutes } from "./themes";
import { dashboardRoutes } from "./dashboard";
import { dashboardCloudflareRoutes } from "./dashboard-cloudflare";
import { inboxRoutes } from "./inbox";
import { publishRoutes } from "./publish";
import { trashRoutes } from "./trash";
import { exportRoutes } from "./export";
import { MAINTENANCE_ROUTES, maintenanceRoutes } from "./maintenance";
import { maintenanceError, maintenanceOn } from "../publisher/maintenance";
import { commentRoutes } from "./comments";
import { integrationRoutes } from "./integrations";
import { aiRoutes } from "./ai";
import { importRoutes } from "./import";
import { type ApiContext, auditFor } from "./context";
import { OWNER_PASSKEY_GRACE_MS, SESSION } from "../config";
import { isSettingsConflict, readSettings } from "../db/settings";
import { mustAddPasskey, readSession } from "../auth/sessions";
import { rateLimit } from "../limiter";
import { assertSameOrigin, clientIp, isChangeMethod } from "../http/request";
import { conflict, forbidden, HttpError, isJsonBody, json, notFound, readTextCapped, unauthorized } from "../http/respond";
import { Router } from "../http/router";

const router = new Router<ApiContext>();
authRoutes(router);
accountRoutes(router);
entryRoutes(router);
mediaRoutes(router);
settingsRoutes(router);
fontRoutes(router);
themeRoutes(router);
inboxRoutes(router);
dashboardRoutes(router);
dashboardCloudflareRoutes(router);
publishRoutes(router);
trashRoutes(router);
exportRoutes(router);
maintenanceRoutes(router);
commentRoutes(router);
integrationRoutes(router);
aiRoutes(router);
importRoutes(router);
router.get("/auth/config", async (context) => {
  // The sign-in screen and the rail show the site's own name and icon, which are public anyway.
  const general = await readSettings(context.env.DB, "general");
  const icon = general.iconMediaId ? await context.env.DB.prepare("SELECT r2_key FROM media WHERE id = ? AND trashed_at IS NULL").bind(general.iconMediaId).first<{ r2_key: string }>() : null;
  return json({
    turnstileSiteKey: context.env.TURNSTILE_SITE_KEY,
    codesAvailable: Boolean(context.env.TURNSTILE_SECRET),
    siteTitle: general.title,
    siteOrigin: context.env.SITE_ORIGIN,
    iconUrl: icon ? `/${icon.r2_key}` : null,
  });
});

/** Registers more routes; each milestone's module adds its own. */
export const apiRouter = router;

/**
 * Receives a signed-in person's JSON body. A body can be sent as slowly as the sender likes, so the
 * caller looks the session up again afterwards: it may have ended, or its owner been disabled,
 * meanwhile. Each route applies its own size cap. Uploads do the same in src/api/media.ts.
 */
async function receiveJson(request: Request): Promise<Request> {
  if (request.body === null || !isJsonBody(request) || !isChangeMethod(request.method)) return request;
  return new Request(request, { body: await readTextCapped(request, SAVE_BODY_BYTES) });
}

export async function handleApi(incoming: Request, env: Env, ctx: Pick<ExecutionContext, "waitUntil">, url: URL, adminPath: string, apiPath: string): Promise<Response> {
  if (isChangeMethod(incoming.method)) assertSameOrigin(incoming, env.SITE_ORIGIN);
  const match = router.match(incoming.method, apiPath);
  if (match === "method_not_allowed") throw new HttpError(405, "method_not_allowed", "That method is not allowed here.");
  if (!match) throw notFound();
  const isPublicRoute = PUBLIC_API_ROUTES.has(apiPath) || PUBLIC_ACCOUNT_ROUTES.has(apiPath);
  // Looked up before the body too, so a made-up cookie cannot make the Worker read a large one.
  const arriving = await readSession(env.DB, incoming);
  if (!arriving && !isPublicRoute) throw unauthorized();
  // A page left open by one person never acts for another who has signed in from a second tab since, and
  // never logs them out. Signing in from such a page is allowed: that replaces whoever is there.
  const pageOf = incoming.headers.get(SESSION.personHeader);
  if (arriving && pageOf !== null && pageOf !== arriving.user.id && (!isPublicRoute || apiPath === "/auth/logout")) throw unauthorized();
  const request = arriving ? await receiveJson(incoming) : incoming;
  const session = request === incoming ? arriving : await readSession(env.DB, request);
  if (!session && !isPublicRoute) throw unauthorized();
  const context: ApiContext = { request, env, ctx, url, adminPath, session, ip: clientIp(request) };
  const owesPasskey = session !== null && mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS);
  const isPasskeySetup = PASSKEY_SETUP_ROUTES.has(`${request.method} ${apiPath}`);
  if (owesPasskey && !isPasskeySetup && !isPublicRoute) {
    await recordRefusal(context, apiPath);
    throw forbidden("Add a passkey to keep using the admin.");
  }
  // Changes stop during maintenance, apart from signing in, turning maintenance off and adding a
  // passkey someone owes: the owner who has to turn maintenance off may be held at that step.
  const allowedInMaintenance = apiPath.startsWith("/auth/") || MAINTENANCE_ROUTES.has(apiPath) || (owesPasskey && isPasskeySetup);
  if (isChangeMethod(request.method) && !allowedInMaintenance && (await maintenanceOn(env))) throw maintenanceError();
  try {
    return await match.handler(context, match.params);
  } catch (error) {
    if (isSettingsConflict(error)) throw conflict("Someone else changed these settings at the same moment, so yours were not saved. Reload the page and try again.");
    if (error instanceof HttpError && error.code === "forbidden") await recordRefusal(context, apiPath);
    throw error;
  }
}

/**
 * Reads the editor makes for every role, falling back when the role may not have them, so a refusal
 * here is the screen working as intended.
 */
const ROUTINE_READS: ReadonlySet<string> = new Set(["/settings", "/appearance"]);
/** An address may carry a long made-up id; the audit row keeps this much of it. */
const REFUSED_TARGET_CHARS = 200;

/** Records a signed-in person refused for lack of permission, or until they add a passkey. The refusal stands even if the log cannot be written. */
async function recordRefusal(context: ApiContext, apiPath: string): Promise<void> {
  const { method } = context.request;
  if (!context.session || (!isChangeMethod(method) && ROUTINE_READS.has(apiPath))) return;
  try {
    if (!(await rateLimit(context.env, "refusalRecord", [{ user: context.session.user.id }]))) return;
    await auditFor(context, { action: "permission", target: `${method} ${apiPath}`.slice(0, REFUSED_TARGET_CHARS), outcome: "refused" }).run();
  } catch (error) {
    console.error(JSON.stringify({ event: "refusal_audit_failed", message: error instanceof Error ? error.message : String(error) }));
  }
}
