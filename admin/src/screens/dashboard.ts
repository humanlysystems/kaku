// The dashboard (Dashboard mockup): a period switch, four tiles with
// their trend, what was published each month, what is on the site, SEO health, what is coming up,
// messages and comments, site health, recent activity and drafts to finish.

import { api } from "../api";
import { fanChart, gauge, lineChart, meter, type Series, seriesTable, sparkBars, sparkLine, stackedBars, swatch, type Tone } from "../components/dashboard-charts";
import { maintenanceNotice } from "../components/maintenance";
import { ago, clockTime, fileSize, formatLongDay, greeting, siteDayKey, siteDayMonth, siteWeekdayTime } from "../components/format";
import { cloudflareRow } from "../components/dashboard-cloudflare";
import { type Guide, setupGuide } from "../components/dashboard-guide";
import { entryEditPath, entryLinkText, type LinkedEntryType } from "../components/entry-links";
import { bone } from "../components/lists-loading";
import { avatar, busy, button, errorMessage, linkButton, notice, pageHead, toast } from "../components/ui";
import { h, replace } from "../dom";
import { icon } from "../icons";
import { href, navigate, navigateFromHere, type Screen } from "../router";
import { countsTaker, session } from "../session";
import { redrawRail } from "../shell";

type Kind = LinkedEntryType;
type Period = "7d" | "30d" | "12m";

interface UpdateFailure {
  error: string | null;
  failedAt: string;
  kind: string;
  entry: { id: string; type: Kind; title: string } | null;
  visitorsSee: { publishedAt: string; firstVersion: number | null } | null;
}

interface SeoCheck {
  id: "description" | "altText" | "longTitles" | "socialImage" | "goneLinks" | "files" | "duplicateTitles" | "indexable";
  failing: number;
  checked: number;
  first: { id: string; type: Kind; title: string } | null;
}

interface Dashboard {
  guide: Guide | null;
  media: number;
  mediaBytes: number;
  missingAlt: number;
  failedUpdates: number;
  waitingUpdates: number;
  lastFailure: UpdateFailure | null;
  liveVersion: { id: string; generation: number; live_at: string } | null;
  llmsTxt: boolean;
  shareImage: boolean;
  period: Period;
  today: string;
  counts: {
    keys: string[];
    published: { total: number; previous: number; series: number[] };
    drafts: { total: number; oldestCreatedAt: string | null; series: number[] };
    messages: { new: number; spamThisMonth: number; series: number[] } | null;
    comments: { waiting: number; approvedThisYear: number; series: number[] } | null;
  };
  monthly: { keys: string[]; byKind: Record<Kind, number[]> };
  content: Record<Kind, number>;
  seo: { score: number; previousScore: number | null; checks: SeoCheck[] } | null;
  upcoming: { id: string; type: Kind; title: string; scheduledFor: string }[];
  drafts: { id: string; type: Kind; title: string; updatedAt: string }[];
  activity: { action: string; at: string; name: string | null; entryType: Kind | null; entryTitle: string | null }[] | null;
  health: { lastBuildSeconds: number | null; signInMail: "queued" | "sent" | "failed" | null };
  /** True for owners once Integrations › Cloudflare usage has a token: the Visitors and Cloudflare row then loads. */
  cloudflare: boolean;
}

/** R2's included storage (docs/design.md, "Install, open source and cost"). */
const INCLUDED_STORAGE_BYTES = 10 * 1024 ** 3;
const PERIODS: { value: Period; label: string; before: string }[] = [
  { value: "7d", label: "7 days", before: "the 7 days before" },
  { value: "30d", label: "30 days", before: "the 30 days before" },
  { value: "12m", label: "12 months", before: "the 12 months before" },
];
/** Each kind keeps one colour everywhere on the dashboard, in the palette's fixed order. */
const KINDS: { kind: Kind; name: string; tone: Tone }[] = [
  { kind: "post", name: "Posts", tone: 1 },
  { kind: "project", name: "Projects", tone: 2 },
  { kind: "note", name: "Notes", tone: 3 },
  { kind: "page", name: "Pages", tone: 4 },
];
const toneOf = (kind: Kind): Tone => KINDS.find((one) => one.kind === kind)?.tone ?? 1;
const UPCOMING_LISTED = 4;
const ACTIVITY_SHOWN = 5;

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

// Bucket keys are the site's calendar days ("2026-12-26") and months ("2026-12"): read as UTC dates
// so the browser's own zone never moves them.
const monthName = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const monthYear = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const weekdayShort = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const keyDate = (key: string): Date => new Date(`${key.length === 7 ? `${key}-01` : key}T00:00:00Z`);
const axisLabel = (key: string, period: Period): string => (key.length === 7 ? monthName.format(keyDate(key)) : period === "7d" ? weekdayShort.format(keyDate(key)) : dayMonth.format(keyDate(key)));
const longLabel = (key: string): string => (key.length === 7 ? monthYear.format(keyDate(key)) : `${weekdayShort.format(keyDate(key))} ${dayMonth.format(keyDate(key))}`);

function readPeriod(): Period {
  const wanted = new URLSearchParams(location.search).get("period");
  return PERIODS.some((period) => period.value === wanted) ? (wanted as Period) : "12m";
}

/** The period switch: a segmented control; the choice stays in the address, so Back and reload keep it. */
function periodSwitch(current: Period): HTMLElement {
  return h(
    "div",
    { class: "dash-seg", role: "group", "aria-label": "Period" },
    PERIODS.map((period) => h("button", { type: "button", "aria-pressed": String(period.value === current), onclick: () => period.value !== current && void navigate(`/?period=${period.value}`, { replace: true }) }, period.label)),
  );
}

function tile(label: string, value: number, chart: SVGElement, foot: Node | string, hot = false): HTMLElement {
  return h("div", { class: ["panel", "dash-kpi"] }, h("span", { class: "dash-kpi-label" }, label), h("span", { class: ["dash-kpi-value", hot && "dash-kpi-hot"] }, value.toLocaleString("en-GB")), chart, h("span", { class: "dash-kpi-foot" }, foot));
}

function tiles(data: Dashboard): HTMLElement {
  const { published, drafts, messages, comments } = data.counts;
  const change = published.total - published.previous;
  const before = PERIODS.find((period) => period.value === data.period)!.before;
  const publishedFoot = change === 0 ? `The same as ${before}` : h("span", {}, h("span", { class: change > 0 ? "dash-delta" : "dash-delta-down" }, `${change > 0 ? "+" : "−"}${Math.abs(change)}`), ` on ${before}`);
  const oldest = drafts.oldestCreatedAt ? `Oldest started ${ago(drafts.oldestCreatedAt)}` : "No drafts waiting";
  return h(
    "section",
    { class: ["dash-kpis", messages ? "dash-kpis-4" : "dash-kpis-2"], "aria-label": "At a glance" },
    tile("Published", published.total, sparkLine(published.series, 1), publishedFoot),
    tile("Drafts waiting", drafts.total, sparkBars(drafts.series), oldest),
    messages ? tile("New messages", messages.new, sparkLine(messages.series, "accent"), `${plural(messages.spamThisMonth, "spam message", "spam messages")} stopped this month`, messages.new > 0) : null,
    comments ? tile("Comments to review", comments.waiting, sparkLine(comments.series, 3), `${comments.approvedThisYear.toLocaleString("en-GB")} approved this year`) : null,
  );
}

function panel(id: string, title: string, aside: Node | string | null, ...body: (Node | null)[]): HTMLElement {
  return h("section", { class: ["panel", "dash-card"], "aria-labelledby": id }, h("div", { class: "dash-card-head" }, h("h2", { id, class: "dash-title" }, title), typeof aside === "string" ? h("span", { class: "dash-sub" }, aside) : aside), ...body);
}

const legend = (items: { name: string; tone: Tone; total?: number }[], extraClass?: string): HTMLElement =>
  h("div", { class: ["dash-legend", extraClass] }, items.map((item) => h("span", {}, swatch(item.tone), item.name, item.total === undefined ? null : h("b", {}, item.total.toLocaleString("en-GB")))));

/** Published each month, stacked by kind, with a table view that swaps in for the chart. */
function publishedPanel(data: Dashboard): HTMLElement {
  const series: Series[] = KINDS.map(({ kind, name, tone }) => ({ name, tone, values: data.monthly.byKind[kind] }));
  const labels = data.monthly.keys.map((key) => axisLabel(key, "12m"));
  const chart = stackedBars(labels, series, (index, total) => `${longLabel(data.monthly.keys[index]!)} · ${total} published`, "Entries published each month for the last 12 months, stacked by kind");
  const table = seriesTable("Entries published each month", data.monthly.keys.map(longLabel), series);
  table.hidden = true;
  const toggle = h("button", { type: "button", class: "dash-toggle", "aria-pressed": "false" }, "Show as table");
  toggle.addEventListener("click", () => {
    const showTable = table.hidden;
    table.hidden = !showTable;
    chart.hidden = showTable;
    toggle.setAttribute("aria-pressed", String(showTable));
    toggle.textContent = showTable ? "Show as chart" : "Show as table";
  });
  return panel("dash-published", "Published each month", toggle, legend(series.map((one) => ({ name: one.name, tone: one.tone, total: one.values.reduce((sum, value) => sum + value, 0) }))), chart, table);
}

function contentPanel(data: Dashboard): HTMLElement {
  const items = KINDS.map(({ kind, name, tone }) => ({ name, tone, value: data.content[kind] }));
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return panel(
    "dash-content",
    "Your content",
    `${plural(total, "entry", "entries")} on the site`,
    fanChart(items, total),
    legend(items.map((item) => ({ name: item.name, tone: item.tone, total: item.value })), "dash-legend-centre"),
    h("div", { class: "dash-storage" }, h("div", { class: "dash-storage-row" }, h("span", {}, "Media storage"), h("b", {}, fileSize(data.mediaBytes))), meter(data.mediaBytes / INCLUDED_STORAGE_BYTES, "dash-meter-strong"), h("span", { class: "dash-sub" }, `${plural(data.media, "file", "files")}, of 10 GB free on R2`)),
  );
}

type CheckState = "bad" | "warn" | "ok";
interface CheckLine {
  state: CheckState;
  lead: string;
  rest: string;
  why: string;
  action: { label: string; to: string } | null;
}

/** Where Fix or Review goes: the first entry that fails, opened in its editor. */
const openFirst = (check: SeoCheck, label: string): CheckLine["action"] => (check.first ? { label, to: entryEditPath(check.first.type, check.first.id) } : null);

/** The words of one check; bad checks hurt search results, warnings only weaken them. */
function checkLine(check: SeoCheck, data: Dashboard): CheckLine {
  const failing = check.failing;
  const ok = (text: string): CheckLine => ({ state: "ok", lead: "", rest: text, why: "", action: null });
  switch (check.id) {
    case "description":
      return failing ? { state: "bad", lead: plural(failing, "entry", "entries"), rest: failing === 1 ? " has no description" : " have no description", why: "The site’s own description goes out instead", action: openFirst(check, "Fix") } : ok("Every entry has a description");
    case "altText":
      return failing ? { state: "bad", lead: plural(failing, "image", "images"), rest: failing === 1 ? " has no alt text" : " have no alt text", why: "Screen readers and image search skip them", action: { label: "Fix", to: "/media" } } : ok("Every image has alt text");
    case "longTitles":
      return failing ? { state: "warn", lead: plural(failing, "title", "titles"), rest: failing === 1 ? " is longer than 60 characters" : " are longer than 60 characters", why: "Search results cut them short", action: openFirst(check, "Review") } : ok("Every title fits in search results");
    case "socialImage":
      return failing ? { state: "warn", lead: plural(failing, "post", "posts"), rest: failing === 1 ? " has no social image" : " have no social image", why: data.shareImage ? "Shares show the site’s share image instead" : "Shares show no picture", action: openFirst(check, "Review") } : ok("Every post has a social image");
    case "goneLinks":
      return failing ? { state: "warn", lead: plural(failing, "entry", "entries"), rest: failing === 1 ? " links to a page that is gone" : " link to pages that are gone", why: check.first ? `In “${check.first.title || "Untitled"}”` : "", action: openFirst(check, "Fix") } : ok("No links point to pages that are gone");
    case "files":
      if (failing && !data.liveVersion) return { state: "bad", lead: "Nothing", rest: " is published yet", why: "", action: null };
      return failing ? { state: "bad", lead: "The sitemap", rest: " is behind the site", why: "An update failed; see the notice above", action: null } : ok(data.llmsTxt ? "Sitemap, robots.txt and llms.txt are up to date" : "Sitemap and robots.txt are up to date");
    case "duplicateTitles":
      return failing ? { state: "warn", lead: plural(failing, "entry", "entries"), rest: " share a title with another", why: "Search results can’t tell them apart", action: null } : ok("No two pages share a title");
    case "indexable":
      return failing ? { state: "bad", lead: "Search engines", rest: " are asked not to index the site", why: "Hide the whole site from search is on", action: { label: "Change", to: "/settings/seo" } } : ok("Search engines may index the site");
  }
}

const DAY_MS = 86_400_000;
const CHECK_ORDER: Record<CheckState, number> = { bad: 0, warn: 1, ok: 2 };
const CHECK_MARK: Record<CheckState, string> = { bad: "!", warn: "–", ok: "✓" };

function seoPanel(data: Dashboard, seo: NonNullable<Dashboard["seo"]>): HTMLElement {
  const lines = seo.checks.map((check) => checkLine(check, data)).sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state]);
  const change = seo.previousScore === null ? null : seo.score - seo.previousScore;
  return panel(
    "dash-seo",
    "SEO health",
    "checked just now",
    h(
      "div",
      { class: "dash-seo" },
      h("div", { class: "dash-gauge-box" }, gauge(seo.score), change === null || change === 0 ? h("span", { class: "dash-sub" }, change === 0 ? "The same as last month" : "Your first score") : h("span", { class: "dash-sub" }, h("span", { class: change > 0 ? "dash-delta" : "dash-delta-down" }, `${change > 0 ? "+" : "−"}${Math.abs(change)}`), " since last month")),
      h(
        "div",
        { class: "dash-checks" },
        lines.map((line) =>
          h(
            "div",
            { class: ["dash-check", `dash-check-${line.state}`] },
            h("span", { class: "dash-check-mark", "aria-hidden": "true" }, CHECK_MARK[line.state]),
            h("span", { class: "vh" }, line.state === "ok" ? "Passed: " : line.state === "bad" ? "Problem: " : "Worth a look: "),
            h("span", { class: "dash-check-text" }, h("span", {}, line.lead ? h("b", {}, line.lead) : null, line.rest), line.why ? h("span", { class: "dash-sub" }, line.why) : null),
            line.action ? h("a", { class: "dash-check-action", href: href(line.action.to) }, line.action.label) : null,
          ),
        ),
      ),
    ),
  );
}

function upcomingPanel(data: Dashboard): HTMLElement {
  // The site's days, from the server's `today`; each is midnight UTC, so it is read in UTC.
  const days = Array.from({ length: 7 }, (_, index) => new Date(Date.parse(data.today) + index * DAY_MS));
  const sameDay = (iso: string, day: Date) => siteDayKey(iso) === day.toISOString().slice(0, 10);
  const week = h(
    "div",
    { class: "dash-week", "aria-hidden": "true" },
    days.map((day, index) =>
      h("div", { class: ["dash-day", index === 0 && "dash-today"] }, weekdayShort.format(day), h("b", {}, String(day.getUTCDate())), h("span", { class: "dash-day-dots" }, data.upcoming.filter((entry) => sameDay(entry.scheduledFor, day)).map((entry) => swatch(toneOf(entry.type))))),
    ),
  );
  const listed = data.upcoming.slice(0, UPCOMING_LISTED);
  return panel(
    "dash-upcoming",
    "Coming up",
    h("a", { class: "dash-sub", href: href("/posts?status=scheduled") }, "Scheduled posts"),
    week,
    listed.length
      ? h("div", { class: "dash-list" }, listed.map((entry) => h("a", { class: "dash-li", href: href(entryEditPath(entry.type, entry.id)) }, swatch(toneOf(entry.type)), h("span", { class: "ellipsis" }, entryLinkText(entry.type, entry.title)), h("span", { class: "dash-when" }, siteWeekdayTime(entry.scheduledFor)))))
      : h("p", { class: "dash-sub" }, "Nothing is scheduled. Set a date in the Publish step to schedule a post."),
  );
}

function talkPanel(data: Dashboard): HTMLElement | null {
  const { messages, comments, keys } = data.counts;
  if (!messages || !comments) return null;
  const series: Series[] = [
    { name: "Messages", tone: "accent", values: messages.series },
    { name: "Comments", tone: 3, values: comments.series },
  ];
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  return panel(
    "dash-talk",
    "Messages and comments",
    "spam not counted",
    legend(series.map((one) => ({ name: one.name, tone: one.tone, total: total(one.values) }))),
    lineChart(keys.map((key) => axisLabel(key, data.period)), series, (index) => longLabel(keys[index]!), `Messages and comments for each ${data.period === "12m" ? "month" : "day"} of the period`),
  );
}

type Health = "ok" | "warn" | "failed";
const healthLine = (state: Health, text: string) => h("div", { class: ["dash-health", `dash-health-${state}`] }, state === "ok" ? icon("check", 16, 2.4) : icon("alert", 16, 2.2), h("span", {}, text));

function healthPanel(data: Dashboard): HTMLElement {
  const { lastBuildSeconds, signInMail } = data.health;
  const publishing = data.failedUpdates
    ? healthLine("failed", `${plural(data.failedUpdates, "publish", "publishes")} failed, see above`)
    : !data.liveVersion
      ? healthLine("warn", "Nothing is published yet")
      : lastBuildSeconds !== null
        ? healthLine("ok", lastBuildSeconds < 1 ? "Last publish took under a second" : `Last publish took ${plural(lastBuildSeconds, "second", "seconds")}`)
        : healthLine("ok", "The site is up to date");
  const mail = signInMail === "sent" ? healthLine("ok", "Sign-in mail delivered") : signInMail === "failed" ? healthLine("failed", "The last sign-in mail failed to send") : signInMail === "queued" ? healthLine("warn", "A sign-in mail is waiting to send") : null;
  return panel(
    "dash-health",
    "Site health",
    data.liveVersion ? `live version ${data.liveVersion.generation}` : null,
    publishing,
    mail,
    healthLine("ok", "Security headers and HSTS on"),
    data.missingAlt > 0 ? healthLine("warn", `${plural(data.missingAlt, "image has", "images have")} no alt text`) : healthLine("ok", "Every image has alt text"),
  );
}

/** One audit action in words; the entry, when there is one, by its title. */
function activityText(row: NonNullable<Dashboard["activity"]>[number]): string {
  // Posts are named by their title alone, other kinds with their kind first: "the project “Field Kit”".
  const title = row.entryType ? `“${entryLinkText(row.entryType, row.entryTitle)}”` : "";
  const entry = !row.entryType ? "an entry" : row.entryType === "post" ? title : `the ${row.entryType} ${title}`;
  const sentences: Record<string, string> = {
    publish: `Published ${entry}`,
    unpublish: `Unpublished ${entry}`,
    schedule: `Scheduled ${entry}`,
    entry_deleted: `Moved ${entry} to the trash`,
    theme_installed: "Installed a theme",
    appearance_saved: "Changed the appearance",
    menu_saved: "Changed a menu",
    settings_saved: "Changed the settings",
    invite: "Invited someone to the site",
    accept_invite: "Joined the site",
    comment_approved: "Approved a comment",
    media_uploaded: "Uploaded media",
  };
  return sentences[row.action] ?? row.action;
}

/** Consecutive repeats (four appearance saves in a row) read as one line, the newest. */
const withoutRepeats = (rows: NonNullable<Dashboard["activity"]>) => rows.filter((row, index) => index === 0 || activityText(row) !== activityText(rows[index - 1]!) || row.name !== rows[index - 1]!.name).slice(0, ACTIVITY_SHOWN);

function activityPanel(all: NonNullable<Dashboard["activity"]>): HTMLElement {
  const rows = withoutRepeats(all);
  return panel(
    "dash-activity",
    "Activity",
    "everyone on the site",
    rows.length
      ? h("div", { class: ["dash-list", "dash-activity"] }, rows.map((row) => h("div", { class: "dash-li" }, avatar(row.name || "?"), h("span", { class: "dash-what" }, activityText(row), h("span", { class: "dash-sub" }, `${row.name || "Someone"} · ${clockTime(row.at)}`)))))
      : h("p", { class: "dash-sub" }, "Nothing has happened yet."),
  );
}

function draftsPanel(data: Dashboard): HTMLElement {
  return panel(
    "dash-drafts",
    "Drafts to finish",
    h("a", { class: "dash-sub", href: href("/posts?status=draft") }, "Draft posts"),
    data.drafts.length
      ? h("div", { class: "dash-list" }, data.drafts.map((draft) => h("a", { class: "dash-li", href: href(entryEditPath(draft.type, draft.id)) }, swatch(toneOf(draft.type)), h("span", { class: "ellipsis" }, entryLinkText(draft.type, draft.title)), h("span", { class: "dash-when" }, ago(draft.updatedAt)))))
      : h("p", { class: "dash-sub" }, "No drafts to finish."),
  );
}

/** What the failure means for visitors. */
function failureText(failure: UpdateFailure, waiting: number, liveGeneration: number | undefined): string {
  const time = clockTime(failure.failedAt);
  const gaveUp = `Kaku retried it and gave up ${time.includes(":") ? `at ${time}` : time === "yesterday" ? time : `on ${time}`}.`;
  const reason = failure.error ? `Last error: ${failure.error.replace(/\.$/, "")}.` : "";
  const missed = failure.kind === "unpublish" ? "It is still on the site." : failure.entry ? "The edit didn’t reach the site." : "The change didn’t reach the site.";
  const seen = failure.visitorsSee
    ? `Visitors still see the copy published on ${siteDayMonth(failure.visitorsSee.publishedAt)}${failure.visitorsSee.firstVersion ? ` (first published in v${failure.visitorsSee.firstVersion})` : ""}.`
    : failure.entry && failure.kind === "publish"
      ? "Visitors can’t see it yet."
      : liveGeneration
        ? `Visitors still see site version v${liveGeneration}.`
        : "";
  const queue = waiting === 0 ? "Nothing else is waiting." : `${waiting} more ${waiting === 1 ? "update is" : "updates are"} waiting.`;
  return [gaveUp, reason, missed, seen, queue].filter(Boolean).join(" ");
}

function failureBanner(failure: UpdateFailure, data: Dashboard): HTMLElement {
  const retry = button("Retry now", () => void busy(retry, async () => {
    const go = navigateFromHere();
    await api.post("/dashboard/retry");
    toast("Trying again. This takes a few seconds.");
    await go(`/?period=${data.period}`, { replace: true });
  }), { extraClass: "dash-failure-button" });
  const { entry } = failure;
  return h(
    "div",
    { class: "dash-failure", role: "alert" },
    h("div", { class: "dash-failure-text" }, h("strong", {}, entry ? `Update failed: ${entryLinkText(entry.type, entry.title)}` : "An update failed"), h("span", {}, failureText(failure, data.waitingUpdates, data.liveVersion?.generation))),
    h("div", { class: "dash-failure-actions" }, retry, entry ? linkButton(`Open the ${entry.type}`, entryEditPath(entry.type, entry.id), { kind: "btn2", extraClass: "dash-failure-button" }) : null),
  );
}

/** While the dashboard loads: a title, four tiles and two rows of panels as grey shapes. */
function loading(): HTMLElement {
  const count = () => h("div", { class: ["panel", "dash-sk-stat"] }, bone("lists-sk-w50p"), bone("dash-sk-value"));
  const card = () => h("section", { class: ["panel", "dash-sk-card"] }, bone("lists-sk-w60p", "dash-sk-heading"), bone("dash-sk-block"));
  return h("div", { class: ["dash-sk", "late"], "aria-hidden": "true" }, bone("dash-sk-title"), h("div", { class: "dash-sk-stats" }, [1, 2, 3, 4].map(count)), h("div", { class: "dash-row" }, card(), card()), h("div", { class: "dash-row" }, card(), card()));
}

/** Matches the one-column breakpoint in dashboard.css. */
const ONE_COLUMN = "(max-width: 1100px)";
/** One query for the whole module; each drawing swaps in its own arrangement, so redraws leave nothing behind. */
const oneColumn = typeof matchMedia === "function" ? matchMedia(ONE_COLUMN) : null;
let arrangeShown: (() => void) | null = null;
oneColumn?.addEventListener("change", () => arrangeShown?.());

/**
 * Two columns that stack on their own, so a short card never leaves a hole beside a tall one. In one
 * column the cards themselves move into the order the rows had, wide and narrow in turn, so Tab and
 * screen-reader order always match what is on screen.
 */
function masonry(wide: (HTMLElement | null)[], narrow: (HTMLElement | null)[]): HTMLElement {
  const present = (cards: (HTMLElement | null)[]) => cards.filter((card): card is HTMLElement => card !== null);
  const alternating = present(wide.flatMap((card, index) => [card, narrow[index] ?? null]).concat(narrow.slice(wide.length)));
  const holder = h("div", { class: "dash-masonry" });
  const columns = [h("div", { class: "dash-stack" }), h("div", { class: "dash-stack" })] as const;
  const arrange = () => {
    if (oneColumn?.matches) return replace(holder, ...alternating);
    replace(columns[0], ...present(wide));
    replace(columns[1], ...present(narrow));
    replace(holder, ...columns);
  };
  arrangeShown = () => (holder.isConnected ? arrange() : (arrangeShown = null));
  arrange();
  return holder;
}

function writingActions(data: Dashboard) {
  const recent = data.drafts.find((draft) => draft.type === "post" || draft.type === "page");
  return h("nav", { class: "dash-writing", "aria-label": "Writing" },
    linkButton("New post", "/posts/new"),
    recent ? h("a", { class: "ellipsis", href: href(entryEditPath(recent.type, recent.id)) },
      "Continue draft · ", entryLinkText(recent.type, recent.title)) : null,
    data.waitingUpdates && !data.lastFailure ? h("span", { role: "status" }, "Saved. Updating site…") : null);
}

function draw(holder: HTMLElement, data: Dashboard, title: string): void {
  const maintenanceOn = Boolean(session.maintenance?.on);
  // Drafts take the talk card's place when there is no talk to show, and otherwise sit in the narrow column.
  const talk = talkPanel(data);
  replace(
    holder,
    pageHead(title, { kicker: formatLongDay(), actions: [periodSwitch(data.period), linkButton("View site", session.config?.siteOrigin ?? "/", { kind: "btn2", external: true, extraClass: "dash-view" })] }),
    maintenanceOn ? maintenanceNotice(data.liveVersion?.generation) : null,
    data.lastFailure ? failureBanner(data.lastFailure, data) : null,
    !maintenanceOn ? writingActions(data) : null,
    setupGuide(data.guide),
    tiles(data),
    data.cloudflare ? cloudflareRow(data.period) : null,
    // Two columns that stack on their own, so a short card never leaves a hole beside a tall one.
    masonry(
      [publishedPanel(data), data.seo ? seoPanel(data, data.seo) : healthPanel(data), talk ?? draftsPanel(data), data.activity ? activityPanel(data.activity) : null],
      [contentPanel(data), upcomingPanel(data), data.seo ? healthPanel(data) : null, talk ? draftsPanel(data) : null],
    ),
  );
}

/**
 * Fills the holder from /dashboard. A failed request swaps the skeleton for the error and a Retry
 * button, since render() has already returned and nothing else would ever settle the screen.
 */
function load(holder: HTMLElement): void {
  const period = readPeriod();
  holder.setAttribute("aria-busy", "true");
  replace(holder, h("p", { class: "vh", role: "status" }, "Loading the dashboard…"), loading());
  const name = (session.me?.name || "").split(" ")[0];
  const title = name ? `${greeting()}, ${name}` : greeting();
  const takeCounts = countsTaker();
  api
    .get<Dashboard>(`/dashboard?period=${period}`)
    // The rail beside it shows the same numbers.
    .then((data) => {
      const before = JSON.stringify(session.counts);
      if (JSON.stringify(takeCounts(data)) !== before) redrawRail();
      return data;
    })
    // An answer that arrives after the person moved on (another period, another screen) is dropped,
    // so it neither draws over nothing nor takes the live dashboard's breakpoint arrangement.
    .then((data) => (holder.isConnected ? draw(holder, data, title) : undefined))
    .catch((error: unknown) => replace(holder, pageHead(title, { kicker: formatLongDay() }), notice(errorMessage(error), "danger", "warning"), h("div", {}, button("Retry", () => load(holder), { kind: "btn2" }))))
    .finally(() => holder.removeAttribute("aria-busy"));
}

const screen: Screen = {
  rail: "dashboard",
  render() {
    const holder = h("div", { class: "dash" });
    load(holder);
    return holder;
  },
};

export default screen;
