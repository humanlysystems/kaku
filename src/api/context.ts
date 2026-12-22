// What every admin API handler receives, and the guards it calls before acting.

import type { Role } from "../config";
import { type AuditEvent, auditStatement, type SqlCondition } from "../db/audit";
import { type Capability, can } from "../auth/permissions";
import { isRecentSignIn, type Session } from "../auth/sessions";
import { clientIp, ipPrefix, userAgent } from "../http/request";
import { forbidden, needsRecentSignIn, unauthorized } from "../http/respond";

export interface ApiContext {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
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

export const hasRole = (context: ApiContext, role: Role): boolean => context.session?.user.role === role;

/** An audit statement filled in with the request's user, IP prefix and browser. */
export const auditFor = (context: ApiContext, event: Omit<AuditEvent, "userId" | "ipPrefix" | "userAgent"> & { userId?: string | null }, onlyIf?: SqlCondition) =>
  auditStatement(context.env.DB, { userId: context.session?.user.id ?? null, ...event, ipPrefix: ipPrefix(context.ip), userAgent: userAgent(context.request) }, onlyIf);

export const requestMeta = (context: ApiContext) => ({ userAgent: userAgent(context.request), ipPrefix: ipPrefix(context.ip) });

export const ipOf = (request: Request): string => clientIp(request);
