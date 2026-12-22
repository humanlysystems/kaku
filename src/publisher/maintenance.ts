// Maintenance mode for a D1 restore (docs/design.md, "Install, open source and cost", Backups). While
// it is on, admin changes, the public forms, the Cron Trigger, the publish queue and clean-up stop,
// so nothing writes into the database while Time Travel overwrites it.
//
// Signing in keeps working (passkeys and emailed codes, so the mail queue keeps running), because the
// owner needs to sign in to turn maintenance off again.

import { HttpError } from "../http/respond";
import { publisherStub } from "./dispatch";

export const maintenanceOn = async (env: Env): Promise<boolean> => (await publisherStub(env).maintenance()).on;

/** What a visitor who sends a form meanwhile reads. */
export const FORMS_PAUSED = "The site is being restored. Try again in a few minutes.";

export const maintenanceError = (): HttpError => new HttpError(503, "maintenance", "Kaku is in maintenance mode while the site is restored. Try again once it is turned off.");
