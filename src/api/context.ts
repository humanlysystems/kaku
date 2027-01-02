// What every admin API handler receives, and the guards it calls before acting.

import { OWNER_PASSKEY_GRACE_MS, type Role } from "../config";
import { type AuditEvent, auditStatement, type SqlCondition } from "../db/audit";
import { type Capability, can } from "../auth/permissions";
import { isRecentSignIn, mustAddPasskey, readSession, type Session } from "../auth/sessions";
import { approximatePlace, clientIp, ipPrefix, userAgent } from "../http/request";
import { maintenanceError, maintenanceOn } from "../publisher/maintenance";
import { forbidden, needsRecentSignIn, unauthorized } from "../http/respond";

export interface ApiContext {
  request: Request;
  env: Env;
  ctx: Pick<ExecutionContext, "waitUntil">;
  url: URL;
  adminPath: string;
  session: Session | null;
  ip: string;
}

export function requireSession(context: ApiContext): Session {
  if (!context.session) throw unauthorized();
  return context.session;
}

export function requireCapability(context: ApiContext, capability: Capability): Session {
  const session = requireSession(context);
  if (!can(session.user.role, capability)) throw forbidden();
  return session;
}

export function requireRecentSignIn(context: ApiContext): Session {
  const session = requireSession(context);
  if (!isRecentSignIn(session)) throw needsRecentSignIn();
  return session;
}

/**
 * Looks the session up again after a slow upload: it may have ended, or its owner been disabled or
 * given another role, while the file was arriving. What follows sees the person as they are now.
 * Maintenance may have started as well, and nothing is written while the database is restored.
 */
export async function requireStillSignedIn(context: ApiContext): Promise<Session> {
  context.session = await readSession(context.env.DB, context.request);
  const session = requireSession(context);
  if (mustAddPasskey(session, OWNER_PASSKEY_GRACE_MS)) throw forbidden("Add a passkey to keep using the admin.");
  if (await maintenanceOn(context.env)) throw maintenanceError();
  return session;
}

export const hasRole = (context: ApiContext, role: Role): boolean => context.session?.user.role === role;

/** Audit actions that also keep the approximate place, for "Where" in the sign-in history, which lists both. */
const PLACED_ACTIONS: ReadonlySet<string> = new Set(["sign_in", "reauth"]);

/** An audit statement filled in with the request's user, IP prefix and browser, and for a sign-in or a confirmation its approximate place. */
export const auditFor = (context: ApiContext, event: Omit<AuditEvent, "userId" | "ipPrefix" | "userAgent" | "place"> & { userId?: string | null }, onlyIf?: SqlCondition) =>
  auditStatement(context.env.DB, { userId: context.session?.user.id ?? null, ...event, ipPrefix: ipPrefix(context.ip), userAgent: userAgent(context.request), place: PLACED_ACTIONS.has(event.action) ? approximatePlace(context.request) : "" }, onlyIf);

export const requestMeta = (context: ApiContext) => ({ userAgent: userAgent(context.request), ipPrefix: ipPrefix(context.ip), place: approximatePlace(context.request) });

export const ipOf = (request: Request): string => clientIp(request);
