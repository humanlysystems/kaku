// Settings › Site versions (SettingsVersions and VersionsMakeLive mockups): the frozen copies of the
// public site, Make live for an earlier one, and the backups that exist outside Kaku.

import { api, ApiError } from "../api";
import { h, uid } from "../dom";
import { formatDate } from "./format";
import { shortWhen } from "./people-format";
import { withRecentSignIn } from "./reauth";
import { group, loadingAfterDelay, rowButton, valueRow } from "./settings-rows";
import type { SettingsTab } from "./settings-types";
import { button, emptyState, errorMessage, notice, skeleton, toast } from "./ui";

interface SiteVersion {
  id: string;
  generation: number;
  status: "building" | "live" | "replaced" | "failed";
  started_at: string;
  live_at: string | null;
  error: string | null;
  /** Deferred: a one-line summary of what changed, if the publishing milestone adds one. */
  summary?: string;
}

/** An entry waiting for its schedule; Make live leaves it scheduled. */
interface Scheduled {
  id: string;
  title: string;
  scheduled_for: string;
}

interface VersionsData {
  versions: SiteVersion[];
  scheduled?: Scheduled[];
}

const MINUTE_MS = 60_000;
const SECOND_MS = 1000;
/** A sign-in younger than this needs no new confirmation for Make live. */
const RECENT_SIGN_IN_MS = 10 * MINUTE_MS;

const dayAndTime = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const versionName = (version: SiteVersion) => `v${version.generation}`;

function stat(label: string, value: string): HTMLElement {
  return h("div", { class: "set-stat" }, h("span", { class: "set-stat-label" }, label), h("span", { class: "set-stat-value" }, value));
}

function stats(versions: SiteVersion[]): HTMLElement {
  const live = versions.find((version) => version.status === "live");
  const oldest = versions.reduce<SiteVersion | null>((first, version) => (!first || version.started_at < first.started_at ? version : first), null);
  const latest = versions.filter((version) => version.live_at).sort((a, b) => (b.live_at ?? "").localeCompare(a.live_at ?? ""))[0];
  const seconds = latest?.live_at ? Math.max(1, Math.round((Date.parse(latest.live_at) - Date.parse(latest.started_at)) / SECOND_MS)) : null;
  return h(
    "div",
    { class: "set-stats" },
    stat("Live now", live ? versionName(live) : "None"),
    stat("Kept", `${versions.length} ${versions.length === 1 ? "site version" : "site versions"}`),
    stat("Oldest kept", oldest ? formatDate(oldest.started_at) : "—"),
    stat("Last publish", seconds === null ? "—" : `Live in ${seconds} s`),
  );
}

/** The right-hand cell: the Live pill, Make live, or the state of a version that never went live. */
function actionCell(version: SiteVersion, makeLive: (version: SiteVersion) => void): HTMLElement {
  if (version.status === "live") return h("span", { class: ["pill", "set-pill-live"] }, "Live");
  if (version.status === "building") return h("span", { class: ["pill", "pill-muted"] }, "Building");
  if (version.status === "failed") return h("span", { class: ["pill", "pill-danger"] }, "Failed");
  return rowButton("Make live", () => makeLive(version), { ariaLabel: `Make ${versionName(version)} live` });
}

function versionsTable(versions: SiteVersion[], makeLive: (version: SiteVersion) => void): HTMLElement {
  return h(
    "section",
    { class: ["panel", "set-wide", "panel-scroll"] },
    h(
      "table",
      { class: "tbl" },
      h("caption", { class: "vh" }, "Site versions"),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Site version"), h("th", { scope: "col" }, "What changed"), h("th", { scope: "col" }, "When"), h("th", { scope: "col" }, h("span", { class: "vh" }, "Action")))),
      h(
        "tbody",
        {},
        versions.map((version) =>
          h(
            "tr",
            {},
            h("td", {}, h("strong", {}, versionName(version))),
            h("td", {}, version.status === "failed" ? (version.error ?? "The build failed.") : (version.summary ?? "—")),
            h("td", { class: "nowrap" }, shortWhen(version.live_at ?? version.started_at)),
            h("td", { class: "end" }, actionCell(version, makeLive)),
          ),
        ),
      ),
    ),
  );
}

const listSection = (title: string, items: string[]) => [h("h3", { class: "set-dialog-subtitle" }, title), h("ul", { class: "set-dialog-list" }, items.map((item) => h("li", {}, item)))];

/** "You signed in 25 minutes ago, so…", or nothing when the sign-in is recent enough. */
async function signInNote(): Promise<HTMLElement | null> {
  try {
    const { authenticatedAt } = await api.get<{ authenticatedAt: string }>("/me");
    const age = Date.now() - Date.parse(authenticatedAt);
    if (age < RECENT_SIGN_IN_MS) return null;
    const minutes = Math.round(age / MINUTE_MS);
    return h("p", { class: "set-dialog-note" }, `You signed in ${minutes} minutes ago, so Kaku asks you to confirm it’s you with your passkey first.`);
  } catch {
    return null;
  }
}

/** A dialog card for Make live and its refusal, floating with no dimmed backdrop. */
function versionDialog(title: string, body: (HTMLElement | null)[], actions: (close: (answer: boolean) => void) => HTMLElement[]): Promise<boolean> {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  return new Promise((resolve) => {
    const titleId = uid("dialog");
    const dialog = h("dialog", { class: ["dialog", "set-dialog-wide"], "aria-labelledby": titleId });
    const close = (answer: boolean) => {
      dialog.close();
      dialog.remove();
      returnFocus?.focus();
      resolve(answer);
    };
    dialog.append(h("div", { class: "dialog-body" }, h("h2", { class: "dialog-title", id: titleId }, title), body, h("div", { class: "dialog-actions" }, actions(close))));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close(false);
    });
    document.body.appendChild(dialog);
    dialog.showModal();
  });
}

/** "Future schedules: “Short Days” still goes out on 24 Dec at 09:00." for each waiting entry. */
function scheduleLines(scheduled: Scheduled[]): string[] {
  if (!scheduled.length) return ["Future schedules: scheduled posts still go out at their set times."];
  return scheduled.map((entry) => {
    const due = new Date(entry.scheduled_for);
    return `Future schedules: “${entry.title || "Untitled"}” still goes out on ${dayAndTime.format(due)} at ${clock.format(due)}.`;
  });
}

async function confirmMakeLive(version: SiteVersion, scheduled: Scheduled[]): Promise<boolean> {
  const when = new Date(version.live_at ?? version.started_at);
  const name = versionName(version);
  // Deferred: the entry-by-entry list of what changes needs a diff endpoint from the publishing
  // milestone; until then the dialog lists what is true of every Make live.
  return versionDialog(
    `Make ${name} live?`,
    [
      h("p", { class: "set-dialog-text" }, `Visitors see the site as it was on ${dayAndTime.format(when)} at ${clock.format(when)}, within about 30 seconds.`),
      ...listSection("What changes on the site", [`Posts, pages and projects go back to how they were in ${name}.`, `Site settings go back to how they were in ${name}.`, "Changes that were waiting to publish before now are replaced by this version and are not published."]),
      ...listSection("What stays", ["Drafts and everyone’s unsaved work.", ...scheduleLines(scheduled), "Anything published after this is added on top, as usual."]),
      await signInNote(),
    ],
    (close) => [button("Cancel", () => close(false), { kind: "btn2" }), button(`Make ${name} live`, () => close(true))],
  );
}

/** The refusal, such as a path from the older version now belonging to another entry. */
function showRefusal(version: SiteVersion, message: string): Promise<boolean> {
  return versionDialog(`${versionName(version)} can’t be made live`, [h("p", { class: "set-dialog-text" }, message)], (close) => [button("Close", () => close(false), { kind: "btn2" })]);
}

async function makeLive(version: SiteVersion, scheduled: Scheduled[], reload: () => void): Promise<void> {
  if (!(await confirmMakeLive(version, scheduled))) return;
  try {
    const result = await withRecentSignIn(() => api.post(`/site-versions/${version.id}/make-live`), "Making an earlier site version live");
    if (!result) return;
    toast(`${versionName(version)} is going live.`);
    reload();
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) await showRefusal(version, error.message);
    else toast(errorMessage(error), "error");
  }
}

function backups(): HTMLElement {
  // Deferred: "Export everything" (Download zip) and the Recovery panel's maintenance state need the
  // export and maintenance endpoints; until they exist only the database backup row shows.
  return h("div", { class: "set-wide" }, group("Export and backups", [valueRow("Database backups", "Cloudflare D1 Time Travel", "Any minute in the last 30 days")]));
}

const noVersions = () => h("section", { class: ["panel", "set-wide"] }, emptyState("No site versions yet", "Each publish makes a site version, and they are listed here."));

const versionsSkeleton = () => h("div", { class: "set-stack" }, h("div", { class: "set-stats" }, [1, 2, 3, 4].map(() => h("div", { class: "set-stat" }, skeleton("50%", 12), skeleton("60%", 20)))), h("div", { class: ["panel", "panel-pad", "set-wide"] }, [1, 2, 3, 4, 5].map(() => skeleton("100%"))));

export function versionsTab(): SettingsTab {
  const holder = h("div", { class: "set-stack" });
  const explanation = h(
    "p",
    { class: ["set-wide", "set-explain"] },
    "A site version is a frozen copy of the whole public site. Queued changes publish together as one site version, so a few quick publishes can share one. Make live switches visitors to an earlier one within about 30 seconds and shows what changes first. Owners only; if your last sign-in was more than 10 minutes ago, Kaku asks you to confirm it’s you.",
  );

  const load = () => {
    const stopLoading = loadingAfterDelay(holder, "Loading site versions", versionsSkeleton);
    api
      .get<VersionsData>("/site-versions")
      .then(({ versions, scheduled = [] }) => {
        stopLoading();
        const sorted = [...versions].sort((a, b) => b.generation - a.generation);
        holder.replaceChildren(
          ...(sorted.length ? [stats(sorted), versionsTable(sorted, (version) => void makeLive(version, scheduled, load))] : [noVersions()]),
          explanation,
          backups(),
        );
      })
      .catch((error: unknown) => {
        stopLoading();
        const missing = error instanceof ApiError && error.status === 404;
        holder.replaceChildren(missing ? noVersions() : notice(errorMessage(error), "danger"), explanation, backups());
      });
  };
  load();
  return { element: holder };
}
