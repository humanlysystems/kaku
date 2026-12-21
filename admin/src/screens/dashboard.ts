// The dashboard (Main and MainFailed mockups): counts, recent posts, a quick draft, the latest
// messages and site health.

import { api } from "../api";
import { maintenanceNotice } from "../components/maintenance";
import { ago, entryDate, fileSize, formatLongDay, greeting } from "../components/format";
import { busy, button, errorMessage, linkButton, notice, pageHead, skeleton, statusPill, textField, toast } from "../components/ui";
import { h, replace } from "../dom";
import { icon } from "../icons";
import { href, navigate, type Screen } from "../router";
import { can, session } from "../session";

interface Dashboard {
  counts: { type: string; status: string; n: number }[];
  media: number;
  mediaBytes: number;
  missingAlt: number;
  newMessages: number;
  spamMessages: number;
  projectGroups: string[];
  recent: { id: string; title: string; status: string; updated_at: string; published_at: string | null; scheduled_for: string | null }[];
  messages: { id: string; name: string; body: string; created_at: string }[];
  lastFailure: { id: string; kind: string; error: string; updated_at: string } | null;
  liveVersion: { id: string; generation: number; live_at: string } | null;
}

const stat = (label: string, value: string, detail: string) => h("div", { class: ["panel", "stat"] }, h("span", { class: "stat-label" }, label), h("span", { class: "stat-value" }, value), h("span", { class: "stat-detail" }, detail));

function glance(data: Dashboard): HTMLElement {
  const count = (type: string, status?: string) => data.counts.filter((row) => row.type === type && (!status || row.status === status)).reduce((sum, row) => sum + row.n, 0);
  const postDetail = [`${count("post", "published")} published`, `${count("post", "draft")} ${count("post", "draft") === 1 ? "draft" : "drafts"}`, `${count("post", "scheduled")} scheduled`].join(" · ");
  return h(
    "section",
    { class: "grid-4", "aria-label": "At a glance" },
    stat("Posts", String(count("post")), postDetail),
    can("pagesProjects") ? stat("Projects", String(count("project")), data.projectGroups.join(" · ") || "No groups yet") : stat("Pages", String(count("page")), ""),
    can("messages") ? stat("Messages", `${data.newMessages} new`, `${data.spamMessages} held as spam`) : stat("Drafts", String(count("post", "draft")), "Waiting for you"),
    stat("Media storage", fileSize(data.mediaBytes), `${data.media} ${data.media === 1 ? "file" : "files"}`),
  );
}

function recentPosts(data: Dashboard): HTMLElement {
  return h(
    "section",
    { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", { class: "panel-title" }, "Recent posts"), h("a", { class: "link small", href: href("/posts") }, "All posts")),
    data.recent.length === 0
      ? h("div", { class: "empty" }, h("strong", {}, "No posts yet"), h("p", {}, "Your first post starts with New post."))
      : h(
          "div",
          { class: "panel-scroll" },
          h(
            "table",
            { class: "tbl" },
            h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Title"), h("th", { scope: "col" }, "Status"), h("th", { scope: "col", class: "end" }, "Date"))),
            h("tbody", {}, data.recent.map((post) => h("tr", {}, h("th", { scope: "row" }, h("a", { href: href(`/posts/${post.id}`), class: "dash-title ellipsis" }, post.title || "Untitled")), h("td", {}, statusPill(post.status)), h("td", { class: "end muted nowrap" }, entryDate(post))))),
          ),
        ),
  );
}

function quickDraft(): HTMLElement {
  const title = textField("Title", "", { placeholder: "What’s on your mind?" });
  const note = textField("Note", "", { placeholder: "A few lines to come back to…", rows: 3 });
  const save = h("button", { type: "submit", class: "btn" }, "Save draft");
  return h(
    "form",
    {
      class: ["panel", "panel-pad"],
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
    h("h2", { class: "panel-title" }, "Quick draft"),
    title.element,
    note.element,
    h("div", {}, save),
  );
}

function latestMessages(data: Dashboard): HTMLElement {
  return h(
    "section",
    { class: ["panel", "panel-pad"] },
    h("div", { class: "toolbar" }, h("h2", { class: "panel-title" }, "Messages"), h("span", { class: "muted small" }, "from your contact form")),
    data.messages.length === 0
      ? h("p", { class: "muted small" }, "No new messages.")
      : data.messages.map((message) =>
          h(
            "a",
            { class: "dash-message", href: href("/messages") },
            h("span", { class: "dash-unread", "aria-hidden": "true" }),
            h("span", { class: "vh" }, "Unread: "),
            h("span", { class: "dash-message-text" }, h("strong", { class: "ellipsis" }, message.name), h("span", { class: "muted small ellipsis" }, `${message.body.slice(0, 60)} · ${ago(message.created_at)}`)),
          ),
        ),
  );
}

function siteHealth(data: Dashboard): HTMLElement {
  const items = [
    data.liveVersion ? `Site version ${data.liveVersion.generation} is live` : "Nothing is published yet",
    "Security headers and HSTS on",
    data.missingAlt > 0 ? `${data.missingAlt} ${data.missingAlt === 1 ? "image has" : "images have"} no alt text` : "Every image has alt text",
  ];
  return h("section", { class: ["panel", "panel-pad"] }, h("h2", { class: "panel-title" }, "Site health"), items.map((item) => h("div", { class: "dash-health" }, item)));
}

function failureBanner(failure: NonNullable<Dashboard["lastFailure"]>): HTMLElement {
  return notice(h("div", { class: "dash-failure" }, h("strong", {}, "An update failed"), h("span", {}, `Kaku retried it and gave up. Last error: ${failure.error}`)), "danger", "warning");
}

/** New post while maintenance mode is on: shown, but paused, as new drafts would be refused. */
const pausedNewPost = (): HTMLElement => h("span", { class: ["btn", "maint-paused"], "aria-disabled": "true", title: "Paused during maintenance" }, icon("plus", 14, 2.2), "New post");

function loading(): HTMLElement {
  return h("div", { class: "panels", "aria-busy": "true", "aria-label": "Loading" }, skeleton("40%", 30), h("div", { class: "grid-4" }, [1, 2, 3, 4].map(() => h("div", { class: ["panel", "stat"] }, skeleton("50%"), skeleton("30%", 28)))), h("div", { class: "dash-columns" }, h("div", { class: ["panel", "panel-pad"] }, [1, 2, 3, 4, 5].map(() => skeleton("100%"))), h("div", { class: ["panel", "panel-pad"] }, [1, 2, 3].map(() => skeleton("100%")))));
}

/**
 * Fills the holder from /dashboard. A failed request swaps the skeleton for the error and a Retry
 * button, since render() has already returned and nothing else would ever settle the screen.
 */
function load(holder: HTMLElement): void {
  replace(holder, loading());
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
          actions: [linkButton("View site", session.config?.siteOrigin ?? "/", { kind: "btn2", external: true }), maintenanceOn ? pausedNewPost() : linkButton("New post", "/posts/new", { icon: "plus" })],
        }),
        maintenanceOn ? maintenanceNotice(data.liveVersion?.generation) : null,
        data.lastFailure ? failureBanner(data.lastFailure) : null,
        glance(data),
        h("div", { class: "dash-columns" }, recentPosts(data), h("div", { class: "panels" }, quickDraft(), can("messages") ? latestMessages(data) : null, siteHealth(data))),
      );
    })
    .catch((error: unknown) => replace(holder, pageHead(title, { kicker: formatLongDay() }), notice(errorMessage(error), "danger", "warning"), h("div", {}, button("Retry", () => load(holder), { kind: "btn2" }))));
}

const screen: Screen = {
  rail: "dashboard",
  render() {
    const holder = h("div", { class: "panels" });
    load(holder);
    return holder;
  },
};

export default screen;
