// Settings › Site versions › Recovery: maintenance mode and the recovery number for a D1 restore.
// Every signed-in person can read whether it is on (the admin shows a notice); only owners with a
// recent sign-in change it.

import { auditFor, requireCapability, requireRecentSignIn, requireSession, type ApiContext } from "./context";
import { asBody, bool } from "../http/validate";
import { conflict, json, readJson } from "../http/respond";
import type { Router } from "../http/router";
import { publisherStub } from "../publisher/dispatch";

/** Paths that keep working during maintenance: these routes, and everything under /auth. */
export const MAINTENANCE_ROUTES = new Set(["/maintenance", "/maintenance/recovery"]);

async function readMaintenance(context: ApiContext): Promise<Response> {
  const session = requireSession(context);
  const state = await publisherStub(context.env).maintenance();
  return json(session.user.role === "owner" ? state : { on: state.on, since: state.since });
}

async function setMaintenance(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  requireRecentSignIn(context);
  const on = bool(asBody(await readJson(context.request, 1_000)), "on");
  const state = await publisherStub(context.env).setMaintenance(on);
  await auditFor(context, { action: on ? "maintenance_on" : "maintenance_off", outcome: "done" }).run();
  return json(state);
}

async function raiseRecovery(context: ApiContext): Promise<Response> {
  requireCapability(context, "settings");
  requireRecentSignIn(context);
  const stub = publisherStub(context.env);
  if (!(await stub.maintenance()).on) throw conflict("Turn on maintenance mode first.", { code: "maintenance_off" });
  const state = await stub.raiseRecoveryNumber();
  await auditFor(context, { action: "recovery_number_raised", target: String(state.recoveryNumber), outcome: "done" }).run();
  return json(state);
}

export function maintenanceRoutes(router: Router<ApiContext>): void {
  router.get("/maintenance", readMaintenance);
  router.put("/maintenance", setMaintenance);
  router.post("/maintenance/recovery", raiseRecovery);
}
