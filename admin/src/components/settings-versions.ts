// Settings › Site versions (SettingsVersions and VersionsMakeLive mockups): the frozen copies of the
// public site, Make live for an earlier one, and the backups that exist outside Kaku.

import { api, ApiError, pageOwner } from "../api";
import { h, uid } from "../dom";
import { formatDate, formatDateTime } from "./format";
import type { MaintenanceState } from "./maintenance";
import { type ConfirmWays, noteConfirmWays, session } from "../session";
import { refreshMaintenanceNotice, refreshRail } from "../shell";
import { itemActions } from "./item-actions";
import { newestLoad } from "./lists-loading";
import { shortWhen } from "./people-format";
import { withRecentSignIn } from "./reauth";
import { group, loadingAfterDelay, rowButton, valueRow } from "./settings-rows";
import type { SettingsTab } from "./settings-types";
import { button, confirmDialog, emptyState, errorMessage, notice, skeleton, toast, showDialog } from "./ui";
import { screenGuard, untilLeft } from "../router";

interface SiteVersion {
  id: string;
  generation: number;
  status: "building" | "live" | "replaced" | "failed";
  started_at: string;
  live_at: string | null;
  error: string | null;
  /** What the version applied, such as “Published “X”” or “3 changes”; null for one that never went live. */
  summary: string | null;
  /** The people whose changes it applied; empty when only the system or visitors made them. */
  by: string[];
}

/** GET /site-versions/:id/diff: what making a version live changes, by public path. */
interface VersionDiff {
  total?: number;
  added: string[];
  removed: string[];
  changed: string[];
  /** The entries that leave the site, come back to it, or get the text of `textFrom` back, with their current titles. */
  entries: { path: string; title: string; change: "goes" | "comes" | "text"; textFrom: string | null }[];
  menus: { location: "header" | "footer"; savedAt: string | null }[];
  /** Whole sentences, and the names of the settings that are too long to quote. */
  settings: { lines: string[]; others: string[] };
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

/** "Asha Rao", "Asha Rao and Ben Ito", "Asha Rao and 2 others". */
function peopleLine([first, second, ...more]: string[]): string {
  if (!first) return "—";
  if (!second) return first;
  return `${first} and ${more.length ? `${more.length + 1} others` : second}`;
}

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

type MakeLive = (version: SiteVersion, run: RunAction) => void;
type RunAction = ReturnType<typeof itemActions>;

/** The right-hand cell: the Live pill, Make live, or the state of a version that never went live. */
function actionCell(version: SiteVersion, makeLive: MakeLive, reload: () => Promise<void>): HTMLElement {
  if (version.status === "live") return h("span", { class: ["pill", "set-pill-live"] }, "Live");
  if (version.status === "building") return h("span", { class: ["pill", "pill-muted"] }, "Building");
  if (version.status === "failed") return h("span", { class: ["pill", "pill-danger"] }, "Failed");
  const cell = h("span", {}, rowButton("Make live", () => makeLive(version, run), { ariaLabel: `Make live: ${versionName(version)}` }));
  // One item for the whole table: only one version goes live at a time.
  const run = itemActions("site-version/live", cell, reload);
  return cell;
}

function versionsTable(versions: SiteVersion[], makeLive: MakeLive, reload: () => Promise<void>): HTMLElement {
  return h(
    "section",
    { class: ["panel", "set-wide", "panel-scroll", "lists-table"] },
    h(
      "table",
      { class: ["tbl", "tbl-bold-head"] },
      h("caption", { class: "vh" }, "Site versions"),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Site version"), h("th", { scope: "col" }, "What changed"), h("th", { scope: "col" }, "By"), h("th", { scope: "col" }, "When"), h("th", { scope: "col" }, h("span", { class: "vh" }, "Action")))),
      h(
        "tbody",
        {},
        versions.map((version) =>
          h(
            "tr",
            {},
            h("td", { class: "lists-wide" }, h("strong", {}, versionName(version))),
            h("td", {}, version.status === "failed" ? (version.error ?? "The build failed.") : (version.summary ?? "—"), h("span", { class: "lists-phone" }, [versionName(version), ...(version.by.length > 0 ? [peopleLine(version.by)] : []), shortWhen(version.live_at ?? version.started_at)].join(" · "))),
            h("td", { class: ["nowrap", "lists-wide"] }, peopleLine(version.by)),
            h("td", { class: ["nowrap", "lists-wide"] }, shortWhen(version.live_at ?? version.started_at)),
            h("td", { class: "end" }, actionCell(version, makeLive, reload)),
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
    const data = await api.get<ConfirmWays & { user: { id: string }; signedInAgoMs: number }>("/me");
    if (data.user.id === pageOwner.id) noteConfirmWays(data);
    const age = data.signedInAgoMs;
    if (age < RECENT_SIGN_IN_MS) return null;
    const minutes = Math.round(age / MINUTE_MS);
    return h("p", { class: "set-dialog-note" }, `You signed in ${minutes} minutes ago, so Kaku will ask you to confirm it’s you first.`);
  } catch {
    return null;
  }
}

/** A dialog card for Make live and its refusal, floating over the blurred page. */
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
    showDialog(dialog);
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

/** Entries named one by one in the dialog; the rest of a large change shows as a count. */
const DIFF_LINES_NAMED = 8;

/** The entries that go back to Drafts, since the version did not have them published. */
function draftsSection(diff: VersionDiff, name: string): HTMLElement[] {
  const titles = diff.entries.filter(({ change }) => change === "goes").map(({ title }) => `“${title || "Untitled"}”`);
  if (!titles.length) return [];
  const more = titles.length - DIFF_LINES_NAMED;
  const [were, texts, them] = titles.length === 1 ? ["It was", "Its", "it"] : ["They were", "Their", "them"];
  return [
    ...listSection("Becomes a draft", [...titles.slice(0, DIFF_LINES_NAMED), ...(more > 0 ? [`${more} more`] : [])]),
    h("p", { class: "hint set-dialog-more" }, `${were} not published yet in ${name}. ${texts} text is kept, and you can publish ${them} again.`),
  ];
}

/** "Sections and their layouts and the site icon go back to how they were in v3.", for what is too long to quote. */
function settingLines({ lines, others }: VersionDiff["settings"], name: string): string[] {
  if (!others.length) return lines;
  const listed = new Intl.ListFormat("en-GB").format(others);
  return [...lines, `${listed[0]!.toUpperCase()}${listed.slice(1)} ${others.length === 1 ? "goes back to how it was" : "go back to how they were"} in ${name}.`];
}

/**
 * The entry-by-entry lines of the VersionsMakeLive mockup. An entry that comes or gets an earlier
 * text back is named, and so is a menu. The rest is counted in one closing line: lists, tag pages,
 * feeds, and pages that differ only in what surrounds their text.
 */
function diffLines(diff: VersionDiff, name: string): string[] {
  const line = ({ title, change, textFrom }: VersionDiff["entries"][number]): string => {
    return change === "comes" ? `“${title || "Untitled"}” comes back to the site as it was in ${name}.` : `${title || "Untitled"} goes back to its ${textFrom ? dayAndTime.format(new Date(textFrom)) : "earlier"} text.`;
  };
  const named = diff.entries.filter(({ change }) => change !== "goes").map(line);
  // A named entry's own page is told by its line; an address it only leaves is not.
  const own = (goes: boolean) => new Set(diff.entries.filter((entry) => (entry.change === "goes") === goes).map((entry) => entry.path));
  const [gone, shown] = [own(true), own(false)];
  const others = diff.removed.filter((path) => !gone.has(path)).length + [...diff.added, ...diff.changed].filter((path) => !shown.has(path)).length;
  const menus = diff.menus.map((menu) => (menu.savedAt ? `The ${menu.location} menu goes back to the one from ${dayAndTime.format(new Date(menu.savedAt))}.` : `The ${menu.location} menu goes back to how it was in ${name}.`));
  const lines = [...named.slice(0, DIFF_LINES_NAMED), ...menus];
  if (diff.total && diff.total > diff.entries.length)
    lines.push(`Showing ${diff.entries.length} of ${diff.total} entry changes. Restoring this version applies all of them.`);
  const unnamed = others + Math.max(0, named.length - DIFF_LINES_NAMED);
  if (unnamed) lines.push(`${unnamed} other ${unnamed === 1 ? "page or file changes" : "pages and files change"} with them, such as lists, tag pages and feeds.`);
  if (!lines.length && !diff.entries.length) lines.push(`Every page is the same in ${name} as on the site now.`);
  return lines;
}

async function confirmMakeLive(version: SiteVersion, scheduled: Scheduled[]): Promise<boolean> {
  const when = new Date(version.live_at ?? version.started_at);
  const name = versionName(version);
  const stillHere = screenGuard();
  const read = await untilLeft(Promise.all([api.get<VersionDiff>(`/site-versions/${version.id}/diff`).catch(() => null), signInNote()]));
  if (!read || !stillHere()) return false;
  const [diff, note] = read;
  const settings = diff ? settingLines(diff.settings, name) : [`Site settings and menus go back to how they were in ${name}.`];
  return versionDialog(
    `Make ${name} live?`,
    [
      h("p", { class: "set-dialog-text" }, `Visitors will see the site as it was on ${dayAndTime.format(when)} at ${clock.format(when)}.`),
      ...(diff ? draftsSection(diff, name) : []),
      ...listSection("What changes on the site", [...(diff ? diffLines(diff, name) : [`Posts, pages and projects go back to how they were in ${name}.`]), "Other changes that were waiting to publish before now are replaced by this version and are not published."]),
      ...(settings.length ? listSection("Settings that go back", settings) : []),
      ...listSection("What stays", ["Privacy, analytics, spam checks, translation and the redirects you added.", "Drafts and everyone’s unsaved work.", ...scheduleLines(scheduled), "Anything published after this is added on top, as usual."]),
      note,
    ],
    (close) => [button("Cancel", () => close(false), { kind: "btn2" }), button(`Make ${name} live`, () => close(true))],
  );
}

/** A public path in a sentence, such as "/now" in "uses /now, where". */
const PATH_IN_TEXT = /((?<=^|\s)\/[\w/-]+)/;

/** The text with its paths set as code. */
const withPaths = (text: string): (HTMLElement | string)[] => text.split(PATH_IN_TEXT).map((part) => (part.startsWith("/") ? h("code", {}, part) : part));

/** The refusal, with what the owner can do about it when the server names a step. */
function showRefusal(version: SiteVersion, { message, body }: ApiError): Promise<boolean> {
  const step = typeof body.step === "string" ? [h("h3", { class: "set-dialog-subtitle" }, "What you can do"), h("ul", { class: ["set-dialog-list", "set-dialog-steps"] }, h("li", {}, withPaths(body.step)))] : [];
  return versionDialog(`${versionName(version)} can’t be made live`, [h("p", { class: "set-dialog-text" }, withPaths(message)), ...step], (close) => [button("Close", () => close(false), { kind: "btn2" })]);
}

async function makeLive(version: SiteVersion, scheduled: Scheduled[], run: RunAction, reload: () => Promise<void>): Promise<void> {
  const stillHere = screenGuard();
  // The question reads what changes before it opens, and no other version may be asked about meanwhile.
  await run(null, async () => {
    if (!(await confirmMakeLive(version, scheduled))) return;
    try {
      const result = await withRecentSignIn(() => api.post<{ live: boolean }>(`/site-versions/${version.id}/make-live`), "Making an earlier site version live");
      if (!result) return;
      toast(`${versionName(version)} is ${result.value.live ? "live" : "going live"}.`);
      // Posts have come back or gone to Drafts with it, and the rail counts them.
      void refreshRail();
      await reload();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409 && stillHere())) throw error;
      void showRefusal(version, error);
    }
  });
}

function backupsGroup(): HTMLElement {
  return group("Backups", [valueRow("Database backups", "Cloudflare D1 Time Travel", "Any minute in the last 30 days")], "Export everything is in Tools › Export.");
}

/** The Recovery panel reads its state again and draws itself; its two actions exclude each other. */
interface Panel {
  run: RunAction;
  redraw: () => Promise<void>;
}

/** Runs a maintenance change behind a fresh sign-in, then redraws the panel and the frame's notice. */
async function changeMaintenance({ run, redraw }: Panel, control: HTMLButtonElement, reason: string, action: () => Promise<MaintenanceState>, done: string): Promise<void> {
  await run(control, async () => {
    const result = await withRecentSignIn(action, reason);
    if (!result) return;
    session.maintenance = result.value;
    toast(done);
    refreshMaintenanceNotice();
    await redraw();
  });
}

function maintenanceRow(state: MaintenanceState, panel: Panel): HTMLElement {
  const toggle: HTMLButtonElement = rowButton(state.on ? "Turn off" : "Turn on", () =>
    void (async () => {
      const confirmed = await confirmDialog(
        state.on
          ? { title: "Turn maintenance mode off?", text: "Admin changes, scheduled publishing and clean-up start again. Turn it off once the restored database is checked, then make the right site version live.", confirm: "Turn off" }
          : { title: "Turn maintenance mode on?", text: "Admin changes, scheduled publishing and clean-up stop for everyone until you turn it off. Visitors still see the live site. Use it only while the database is restored from a backup.", confirm: "Turn on", danger: true },
      );
      if (!confirmed) return;
      await changeMaintenance(panel, toggle, state.on ? "Turning maintenance mode off" : "Turning maintenance mode on", () => api.put<MaintenanceState>("/maintenance", { on: !state.on }), state.on ? "Maintenance mode is off." : "Maintenance mode is on.");
    })(),
  );
  const since = state.on && state.since ? ` since ${formatDateTime(state.since)}` : "";
  return valueRow(`Maintenance: ${state.on ? "on" : "off"}${since}`, "On only while the database is restored from a backup. Admin changes, scheduled publishing and clean-up stop; visitors still see the live site.", toggle);
}

function recoveryRow(state: MaintenanceState, panel: Panel): HTMLElement {
  const raise: HTMLButtonElement = rowButton("Raise recovery number", () =>
    void (async () => {
      const confirmed = await confirmDialog({
        title: "Raise the recovery number?",
        text: "Only after restoring the database with D1 Time Travel. Kaku then forgets which site version it last made live, so it does not write that into the restored database. It cannot be lowered again.",
        confirm: "Raise recovery number",
        danger: true,
      });
      if (!confirmed) return;
      await changeMaintenance(panel, raise, "Raising the recovery number", () => api.post<MaintenanceState>("/maintenance/recovery"), "Recovery number raised.");
    })(),
  );
  // Raising it only makes sense mid-restore; the server refuses it while maintenance is off.
  raise.disabled = !state.on;
  return valueRow(`Recovery number: ${state.recoveryNumber ?? 0}`, state.on ? "Raise it once, right after the restore" : "Can be raised while maintenance mode is on", raise);
}

/** How often the panel asks again while a Publisher run is still stopping. */
const PUBLISHING_POLL_MS = 3000;

/**
 * While maintenance is on and a run that began before it is still at work, a restore could race its
 * last writes, so the panel says to wait and asks again until the run has stopped.
 */
function publishingNotice(state: MaintenanceState, sawStopping: boolean): HTMLElement | null {
  if (!state.on) return null;
  if (state.publishing) return notice("Publishing is stopping. Wait until this says it has stopped before restoring.", "warn");
  return sawStopping ? notice("Publishing has stopped. You can restore now.", "ok") : null;
}

/** The Recovery panel: maintenance mode and the recovery number for a D1 Time Travel restore. */
function recoveryGroup(): HTMLElement {
  const holder = h("div", {}, group("Recovery", [valueRow("Maintenance", undefined, "Loading…")]));
  let sawStopping = false;
  let isDrawn = false;
  let poll: ReturnType<typeof setTimeout> | undefined;
  // The panel is off the page while the site versions above it load, so what ends the polling is leaving the screen.
  const stillHere = screenGuard();
  const inOrder = newestLoad();
  const redraw = (polling = false): Promise<void> => {
    clearTimeout(poll);
    // Asks on until the run has stopped or the screen is left.
    const askAgain = () => (poll = setTimeout(() => (stillHere() ? void redraw(true) : undefined), PUBLISHING_POLL_MS));
    return inOrder(async (isNewest) => {
      try {
        const state = await api.get<MaintenanceState>("/maintenance", { background: polling });
        if (!isNewest() || !stillHere()) return;
        session.maintenance = state;
        isDrawn = true;
        sawStopping ||= Boolean(state.on && state.publishing);
        holder.replaceChildren(
          group("Recovery", [maintenanceRow(state, panel), recoveryRow(state, panel)], "To restore: turn maintenance mode on, restore the database with D1 Time Travel, raise the recovery number, turn maintenance mode off, then make the right site version live."),
          publishingNotice(state, sawStopping) ?? "",
        );
        if (state.on && state.publishing) askAgain();
      } catch (error) {
        if (!isNewest() || !stillHere()) return;
        // The controls stay when a later read fails: the owner is in the middle of a restore.
        if (isDrawn) askAgain();
        else holder.replaceChildren(group("Recovery", [valueRow("Maintenance", errorMessage(error), "")]));
      }
    });
  };
  // The holder stays while its rows are drawn again, so a question asked in an earlier drawing uses the same lock.
  const panel: Panel = { redraw, run: itemActions("maintenance", holder, redraw) };
  void redraw();
  return holder;
}

function backups(): HTMLElement {
  return h("div", { class: ["set-wide", "set-split"] }, h("div", { class: "set-split-part" }, backupsGroup()), h("div", { class: "set-split-part" }, recoveryGroup()));
}

const noVersions = () => h("section", { class: ["panel", "set-wide"] }, emptyState("No site versions yet", "Each publish makes a site version, and they are listed here."));

const versionsSkeleton = () => h("div", { class: "set-stack" }, h("div", { class: "set-stats" }, [1, 2, 3, 4].map(() => h("div", { class: "set-stat" }, skeleton("50%", 12), skeleton("60%", 20)))), h("div", { class: ["panel", "panel-pad", "set-wide"] }, [1, 2, 3, 4, 5].map(() => skeleton("100%"))));

export function versionsTab(): SettingsTab {
  const holder = h("div", { class: "set-stack" });
  const explanation = h(
    "p",
    { class: ["set-wide", "set-explain"] },
    "A site version is a frozen copy of the whole public site. Queued changes publish together as one site version, so a few quick publishes can share one. Make live switches visitors to an earlier one within about 30 seconds and shows what will change first. Owners only; if your last sign-in was more than 10 minutes ago, Kaku asks you to confirm it’s you.",
  );

  const inOrder = newestLoad();
  // Kept while the versions are drawn again: a maintenance change under way redraws the panel it was started from.
  const backupsAndRecovery = backups();
  const load = (): Promise<void> =>
    inOrder(async (isNewest) => {
      const stopLoading = loadingAfterDelay(holder, "Loading site versions", versionsSkeleton);
      try {
        const { versions, scheduled = [] } = await api.get<VersionsData>("/site-versions");
        stopLoading();
        if (!isNewest()) return;
        const sorted = [...versions].sort((a, b) => b.generation - a.generation);
        holder.replaceChildren(
          ...(sorted.length ? [stats(sorted), versionsTable(sorted, (version, run) => void makeLive(version, scheduled, run, load), load)] : [noVersions()]),
          explanation,
          backupsAndRecovery,
        );
      } catch (error) {
        stopLoading();
        if (!isNewest()) return;
        const missing = error instanceof ApiError && error.status === 404;
        holder.replaceChildren(missing ? noVersions() : notice(errorMessage(error), "danger"), explanation, backupsAndRecovery);
      }
    });
  void load();
  return { element: holder };
}
