// The dashboard (Main and MainFailed mockups): counts, recent posts, a quick draft, the latest
// messages and site health.

import { api } from "../api";
import { maintenanceNotice } from "../components/maintenance";
import { clockTime, fileSize, firstWords, formatDateTime, formatDayMonth, formatLongDay, greeting, shortDate } from "../components/format";
import { entryEditPath, entryLinkText, type LinkedEntryType } from "../components/entry-links";
import { bone } from "../components/lists-loading";
import { languageName, subjectAndText } from "../components/messages-format";
import { busy, button, errorMessage, linkButton, notice, pageHead, statusPill, textField, toast } from "../components/ui";
import { h, replace } from "../dom";
import { icon } from "../icons";
import { href, navigate, type Screen } from "../router";
import { can, session } from "../session";

interface RecentPost {
  id: string;
  title: string;
  status: string;
  updated_at: string;
  published_at: string | null;
  scheduled_for: string | null;
  updateFailed: boolean;
}

interface NewMessage {
  id: string;
  name: string;
  /** The start of the message, translated when there is a translation. */
  text: string;
  translated_from: string | null;
  created_at: string;
}

interface UpdateFailure {
  error: string | null;
  failedAt: string;
  kind: string;
  entry: { id: string; type: LinkedEntryType; title: string } | null;
  visitorsSee: { publishedAt: string; firstVersion: number | null } | null;
}

interface Dashboard {
  counts: { type: string; status: string; n: number }[];
  media: number;
  mediaBytes: number;
  missingAlt: number;
  newMessages: number;
  spamMessages: number;
  projectGroups: string[];
  recent: RecentPost[];
  messages: NewMessage[];
  failedUpdates: number;
  waitingUpdates: number;
  lastFailure: UpdateFailure | null;
  liveVersion: { id: string; generation: number; live_at: string } | null;
  llmsTxt: boolean;
}

/** R2's included storage (docs/design.md, "Install, open source and cost"). */
const INCLUDED_STORAGE_BYTES = 10 * 1024 ** 3;
/** How much of a message the dashboard shows before it is cut, always between words. */
const PREVIEW_MAX = 42;

const stat = (label: string, value: string, detail: string, options: { isNew?: boolean; meter?: HTMLElement } = {}) =>
  h("div", { class: ["panel", "stat"] }, h("span", { class: "stat-label" }, label), h("span", { class: ["stat-value", options.isNew && "stat-new"] }, value), options.meter, h("span", { class: "stat-detail" }, detail));

/** The storage bar. A decoration: the text under it says the same. */
function storageMeter(bytes: number): HTMLElement {
  const fill = h("span");
  fill.style.width = `${Math.min(100, (bytes / INCLUDED_STORAGE_BYTES) * 100)}%`;
  return h("div", { class: "stat-meter", "aria-hidden": "true" }, bytes > 0 ? fill : null);
}

function glance(data: Dashboard): HTMLElement {
  const count = (type: string, status?: string) => data.counts.filter((row) => row.type === type && (!status || row.status === status)).reduce((sum, row) => sum + row.n, 0);
  const postDetail = [`${count("post", "published")} published`, `${count("post", "draft")} ${count("post", "draft") === 1 ? "draft" : "drafts"}`, `${count("post", "scheduled")} scheduled`].join(" · ");
  return h(
    "section",
    { class: "grid-4", "aria-label": "At a glance" },
    stat("Posts", String(count("post")), postDetail),
    can("pagesProjects") ? stat("Projects", String(count("project")), data.projectGroups.join(" · ") || "No groups yet") : stat("Pages", String(count("page")), ""),
    can("messages") ? stat("Messages", `${data.newMessages} new`, `${data.spamMessages} held as spam`, { isNew: data.newMessages > 0 }) : stat("Drafts", String(count("post", "draft")), "Waiting for you"),
    stat("Media storage", fileSize(data.mediaBytes), `${data.media} ${data.media === 1 ? "file" : "files"}, of 10 GB free on R2`, { meter: storageMeter(data.mediaBytes) }),
  );
}

/** "24 Dec, 09:00" for a schedule, otherwise the day the post was published or last edited. */
function postDate(post: RecentPost): string {
  if (post.status === "scheduled" && post.scheduled_for) return formatDateTime(post.scheduled_for);
  return shortDate(post.status === "published" && post.published_at ? post.published_at : post.updated_at);
}

/** The dashboard's own colours: a schedule is blue here and amber in the list of posts, as in the mockups. */
function postPill(post: RecentPost): HTMLElement {
  if (post.updateFailed) return h("span", { class: ["pill", "pill-danger", "dash-pill"] }, "Update failed");
  const pill = statusPill(post.status);
  pill.classList.add("dash-pill");
  if (post.status === "scheduled") pill.classList.replace("pill-scheduled", "pill-info");
  return pill;
}

function recentPosts(data: Dashboard): HTMLElement {
  return h(
    "section",
    { class: ["panel", "dash-recent"] },
    h("div", { class: "dash-recent-head" }, h("h2", { class: "dash-title" }, "Recent posts"), h("a", { class: "dash-all", href: href("/posts") }, "All posts")),
    data.recent.length === 0
      ? h("div", { class: "empty" }, h("strong", {}, "No posts yet"), h("p", {}, "Your first post starts with New post."))
      : h(
          "div",
          { class: "panel-scroll" },
          h(
            "table",
            { class: ["tbl", "dash-posts"] },
            h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Title"), h("th", { scope: "col" }, "Status"), h("th", { scope: "col", class: "end" }, "Date"))),
            h("tbody", {}, data.recent.map((post) => h("tr", {}, h("th", { scope: "row" }, h("a", { href: href(`/posts/${post.id}`), class: ["dash-post", "ellipsis"] }, post.title || "Untitled")), h("td", {}, postPill(post)), h("td", { class: "end muted nowrap" }, postDate(post))))),
          ),
        ),
  );
}

/** A small form for an idea. While the site is restored it stays in view, switched off. */
function quickDraft(paused: boolean): HTMLElement {
  const title = textField("Title", "", { placeholder: paused ? "Paused during maintenance" : "What’s on your mind?" });
  const note = textField("Note", "", { placeholder: paused ? "Paused during maintenance" : "A few lines to come back to…", rows: 3 });
  const save = h("button", { type: "submit", class: ["btn", "dash-save"], disabled: paused }, "Save draft");
  title.input.disabled = paused;
  note.input.disabled = paused;
  return h(
    "form",
    {
      class: ["panel", "dash-panel", "dash-draft"],
      "aria-label": "Quick draft",
      onsubmit: (event: SubmitEvent) => {
        event.preventDefault();
        if (!title.input.value.trim() && !note.input.value.trim()) return;
        void busy(save, async () => {
          await api.post("/dashboard/quick-draft", { title: title.input.value, body: note.input.value });
          title.input.value = "";
          note.input.value = "";
          toast("Draft saved to Posts.");
          await navigate("/", { replace: true });
        });
      },
    },
    h("h2", { class: "dash-title" }, "Quick draft"),
    title.element,
    note.element,
    save,
  );
}

function messageLines(message: NewMessage): { title: string; detail: string } {
  const { subject, text } = subjectAndText(message.text);
  const time = clockTime(message.created_at);
  const preview = message.translated_from ? `Translated from ${languageName(message.translated_from)}` : text === message.text ? "" : firstWords(text, PREVIEW_MAX);
  return { title: [message.name || "No name", subject].filter(Boolean).join(" · "), detail: [preview, time].filter(Boolean).join(" · ") };
}

function latestMessages(data: Dashboard): HTMLElement {
  return h(
    "section",
    { class: ["panel", "dash-panel", "dash-messages"] },
    h("div", { class: "dash-messages-head" }, h("h2", { class: "dash-title" }, "Messages"), h("span", { class: "muted small" }, "from your contact form")),
    data.messages.length === 0
      ? h("p", { class: "muted small" }, "No new messages.")
      : data.messages.map((message) => {
          const { title, detail } = messageLines(message);
          return h("a", { class: "dash-message", href: href(`/messages?open=${message.id}`) }, h("span", { class: "dash-unread", "aria-hidden": "true" }), h("span", { class: "vh" }, "Unread: "), h("span", { class: "dash-message-text" }, h("strong", { class: "ellipsis" }, title), h("span", { class: "muted small ellipsis" }, detail)));
        }),
  );
}

type Health = "ok" | "warn" | "failed";

const healthLine = (state: Health, text: string) => h("div", { class: ["dash-health", `dash-health-${state}`] }, state === "ok" ? icon("check", 16, 2.4) : icon("alert", 16, 2.2), h("span", {}, text));

function siteHealth(data: Dashboard): HTMLElement {
  const rebuilt = data.llmsTxt ? "sitemap.xml and llms.txt rebuilt on publish" : "sitemap.xml rebuilt on publish";
  const publishing = data.failedUpdates ? healthLine("failed", `${data.failedUpdates} ${data.failedUpdates === 1 ? "publish" : "publishes"} failed, see above`) : data.liveVersion ? healthLine("ok", rebuilt) : healthLine("warn", "Nothing is published yet");
  return h(
    "section",
    { class: ["panel", "dash-panel", "dash-health-panel"] },
    h("h2", { class: "dash-title" }, "Site health"),
    publishing,
    healthLine("ok", "Security headers and HSTS on"),
    data.missingAlt > 0 ? healthLine("warn", `${data.missingAlt} ${data.missingAlt === 1 ? "image has" : "images have"} no alt text`) : healthLine("ok", "Every image has alt text"),
  );
}

/** What the failure means for visitors, in the words of the MainFailed mockup. */
function failureText(failure: UpdateFailure, waiting: number, liveGeneration: number | undefined): string {
  const time = clockTime(failure.failedAt);
  const gaveUp = `Kaku retried it and gave up ${time.includes(":") ? `at ${time}` : time === "yesterday" ? time : `on ${time}`}.`;
  const reason = failure.error ? `Last error: ${failure.error.replace(/\.$/, "")}.` : "";
  const missed = failure.kind === "unpublish" ? "It is still on the site." : failure.entry ? "Your edit didn’t reach the site." : "Your change didn’t reach the site.";
  const seen = failure.visitorsSee
    ? `Visitors still see the copy published on ${formatDayMonth(failure.visitorsSee.publishedAt)}${failure.visitorsSee.firstVersion ? ` (first published in v${failure.visitorsSee.firstVersion})` : ""}.`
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
    await api.post("/dashboard/retry");
    toast("Trying again. This takes a few seconds.");
    await navigate("/", { replace: true });
  }), { extraClass: "dash-failure-button" });
  const { entry } = failure;
  return h(
    "div",
    { class: "dash-failure", role: "alert" },
    h("div", { class: "dash-failure-text" }, h("strong", {}, entry ? `Update failed: ${entryLinkText(entry.type, entry.title)}` : "An update failed"), h("span", {}, failureText(failure, data.waitingUpdates, data.liveVersion?.generation))),
    h("div", { class: "dash-failure-actions" }, retry, entry ? linkButton(`Open the ${entry.type}`, entryEditPath(entry.type, entry.id), { kind: "btn2", extraClass: "dash-failure-button" }) : null),
  );
}

/** New post while maintenance mode is on: shown, but paused, as new drafts would be refused. */
const pausedNewPost = (): HTMLElement => h("span", { class: ["btn", "maint-paused"], "aria-disabled": "true", title: "Paused during maintenance" }, icon("plus", 14, 2.4), "New post");

/** The LoadingDashboard mockup: a title, four counts, six rows and the side panel as grey shapes. */
function loading(): HTMLElement {
  const count = () => h("div", { class: ["panel", "dash-sk-stat"] }, bone("lists-sk-w50p"), bone("dash-sk-value"));
  const row = () => h("div", { class: "lists-sk-row" }, bone("lists-sk-name"), bone("lists-sk-pill"), bone("lists-sk-meta"), bone("lists-sk-date"));
  return h(
    "div",
    { class: "dash-sk", "aria-hidden": "true" },
    bone("dash-sk-title"),
    h("div", { class: "dash-sk-stats" }, [1, 2, 3, 4].map(count)),
    h("div", { class: "dash-sk-columns" }, h("section", { class: ["panel", "lists-sk-panel"] }, [1, 2, 3, 4, 5, 6].map(row)), h("section", { class: ["panel", "dash-sk-side"] }, bone("lists-sk-w60p", "dash-sk-heading"), bone("dash-sk-block"), bone("dash-sk-line"), bone("lists-sk-w70p", "dash-sk-short"))),
  );
}

/**
 * Fills the holder from /dashboard. A failed request swaps the skeleton for the error and a Retry
 * button, since render() has already returned and nothing else would ever settle the screen.
 */
function load(holder: HTMLElement): void {
  holder.setAttribute("aria-busy", "true");
  replace(holder, h("p", { class: "vh", role: "status" }, "Loading the dashboard…"), loading());
  const name = (session.me?.name || "").split(" ")[0];
  const title = name ? `${greeting()}, ${name}` : greeting();
  api
    .get<Dashboard>("/dashboard")
    .then((data) => {
      const maintenanceOn = Boolean(session.maintenance?.on);
      replace(
        holder,
        pageHead(title, {
          kicker: formatLongDay(),
          actions: [linkButton("View site", session.config?.siteOrigin ?? "/", { kind: "btn2", external: true, extraClass: "dash-view" }), maintenanceOn ? pausedNewPost() : linkButton("New post", "/posts/new", { icon: "plus" })],
        }),
        maintenanceOn ? maintenanceNotice(data.liveVersion?.generation) : null,
        data.lastFailure ? failureBanner(data.lastFailure, data) : null,
        glance(data),
        h("div", { class: "dash-columns" }, recentPosts(data), h("div", { class: "dash-side" }, quickDraft(maintenanceOn), can("messages") ? latestMessages(data) : null, siteHealth(data))),
      );
    })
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
