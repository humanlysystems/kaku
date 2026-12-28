// Maintenance mode (the Recovery panel of the SettingsVersions mockup): the notice
// every signed-in person sees while the database is being restored, and the owner's controls.

import { api } from "../api";
import { h } from "../dom";
import { href } from "../router";
import { can, session } from "../session";

export interface MaintenanceState {
  on: boolean;
  since: string | null;
  /** Owners only: raised after a restore so the Publisher forgets the site version it last recorded as live. */
  recoveryNumber?: number;
  /** A Publisher run is still at work; one under way when maintenance went on stops at its next step. */
  publishing?: boolean;
}

/** Reads the state into the session. A failure leaves the last known state, as the notice is advisory. */
export async function loadMaintenance(background = false): Promise<MaintenanceState | null> {
  try {
    session.maintenance = await api.get<MaintenanceState>("/maintenance", { background, settles: true });
  } catch {
    // The server still refuses changes during maintenance, with its own message.
  }
  return session.maintenance;
}

/**
 * The amber notice. The dashboard knows the live site version and names it; other screens say the
 * live site, as they have no version number to hand.
 */
export function maintenanceNotice(liveGeneration?: number): HTMLElement {
  const what = liveGeneration ? `site version v${liveGeneration}` : "the live site";
  return h(
    "div",
    { class: "maint-notice", role: "status" },
    h(
      "div",
      { class: "maint-notice-text" },
      h("strong", {}, "Maintenance mode is on"),
      h("span", {}, `The site is being restored from a backup. Visitors still see ${what}. Editing, publishing, scheduled posts and clean-up are paused until maintenance mode is turned off.`),
    ),
    can("settings") ? h("div", {}, h("a", { class: "maint-notice-link", href: href("/settings/versions") }, "Site versions")) : null,
  );
}
