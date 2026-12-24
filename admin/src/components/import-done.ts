// Step 5, Done (ImportDone mockup): what was imported, what was skipped and why, what was changed,
// and the redirects made. A stopped import shows the same lists for what it imported before Stop.

import { api, apiConfig } from "../api";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { href, navigate } from "../router";
import { fileSize, formatDate } from "./format";
import { commentsSkippedText, countRow, type ImportView, importFrame, importGroup, listing, plural, publishedAndDrafts, sectionsText } from "./import-parts";
import { withRecentSignIn } from "./reauth";
import { busy, errorMessage, linkButton, notice, toast } from "./ui";

/** Why an image was not copied, as the done screen says it, by the reason the server stored. */
const IMAGE_REASON: Record<string, string> = {
  not_found: "Not found at the old address: the old site answered 404.",
  timeout: "The old site did not answer within 30 seconds.",
  failed: "The old site answered with an error.",
  refused: "The address is not a public https address, so Kaku does not fetch it.",
  too_large: "Larger than 10 MB, the most Kaku copies.",
  not_image: "The file is not an image Kaku can show.",
  over_limit: "Past the 2,000 images Kaku copies from one import.",
  no_origin: "The export does not say the old site’s address, so Kaku could not fetch it.",
};

/** Why a published item came in as a draft, by the reason the server stored. */
const DRAFTED_REASON: Record<string, string> = {
  password: "They had a password on the old site, so they came in as drafts. Publish each one when it may be public.",
  members: "They were for members or paid subscribers on the old site, so they came in as drafts. Publish each one when it may be public.",
};

/** Reasons Try again can change; the others give the same answer every time. */
const RETRYABLE = new Set(["not_found", "timeout", "failed"]);

function disclosure(title: string, hint: string, items: string[], open = false): HTMLElement {
  return h(
    "details",
    { class: "imp-details", open },
    h("summary", {}, h("span", { class: "imp-chev" }, icon("chevronRight", 12, 2.6)), h("span", { class: "set-label" }, title, h("span", { class: "set-hint" }, hint))),
    h("ul", {}, items.map((item) => h("li", {}, item))),
  );
}

/** "/wp-content/uploads/…/shed-roof.jpg" for an address on the old site, the whole address otherwise. */
function shortAddress(url: string, oldOrigin: string | null): string {
  return oldOrigin && url.startsWith(oldOrigin) ? url.slice(oldOrigin.length) || "/" : url.replace(/^zip:/, "");
}

/** "23 December 2026, 10:42", as the mockup writes when the import finished. */
const finishedAt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

function headline(view: ImportView): Child[] {
  const { report } = view;
  const finished = view.import.finishedAt;
  const minutes = view.import.startedAt && finished ? Math.max(1, Math.round((Date.parse(finished) - Date.parse(view.import.startedAt)) / 60_000)) : null;
  const skipped = view.found.skipped.reduce((sum, group) => sum + group.count, 0) + (report?.images.failed.length ?? 0);
  const status = view.import.status;
  const when = finished ? `${finishedAt.format(new Date(finished))}${minutes ? `, after ${plural(minutes, "minute")}` : ""}. ` : "";
  const counts = `${plural(report?.items.posts ?? 0, "post")} and ${plural(report?.items.pages ?? 0, "page")} are in Kaku${skipped > 0 ? `, and ${plural(skipped, "item")} ${skipped === 1 ? "was" : "were"} skipped` : ""}.`;
  const live = status === "done" && (report?.items.live ?? 0) > 0 ? " The published ones are live on your site." : status === "done" ? "" : " Nothing went live; they are drafts.";
  const title = status === "done" ? "Import finished" : status === "stopped" ? "Import stopped" : "Import stopped after an error";
  const headingId = uid("done");
  return [
    h(
      "section",
      { class: "imp-done", "aria-labelledby": headingId },
      h("span", { class: ["imp-mark-big", status !== "done" && "imp-mark-big-warn"] }, icon(status === "done" ? "check" : "warning", 16, 3)),
      h("span", { class: "imp-done-text" }, h("h2", { id: headingId }, title), h("span", {}, `${when}${counts}${live}${view.import.error ? ` ${view.import.error}` : ""}`)),
    ),
  ];
}

function importedGroup(view: ImportView): HTMLElement {
  const report = view.report!;
  const { found } = view;
  const postsFound = found.posts.published + found.posts.drafts;
  const pagesFound = found.pages.published + found.pages.drafts;
  const redirectParts = [report.redirects.items > 0 ? `${report.redirects.items} posts and pages` : "", report.redirects.categories > 0 ? plural(report.redirects.categories, "category page") : ""].filter(Boolean);
  return importGroup("Imported", [
    countRow("Posts", publishedAndDrafts(report.items.livePosts, report.items.posts - report.items.livePosts), `${report.items.posts} of ${postsFound}`),
    pagesFound > 0 ? countRow("Pages", publishedAndDrafts(report.items.livePages, report.items.pages - report.items.livePages), `${report.items.pages} of ${pagesFound}`) : null,
    countRow("Tags", report.tagsTrimmed > 0 ? `${plural(report.tagsTrimmed, "post")} had more than 5 and kept their first 5` : "", String(report.tags)),
    countRow("Sections", sectionsText(report.sections), String(report.sections.existing.length + report.sections.created.length)),
    report.images.total > 0 ? countRow("Images in Media", report.images.bytes > 0 ? fileSize(report.images.bytes) : "", `${report.images.copied} of ${report.images.total}`) : null,
    found.comments > 0 ? countRow("Comments", commentsSkippedText(report.commentsSkipped, "done"), `${report.comments} of ${found.comments}`) : null,
    countRow("Redirects", listing(redirectParts), String(report.redirects.items + report.redirects.categories)),
  ]);
}

function skippedGroup(view: ImportView): HTMLElement | null {
  const report = view.report!;
  const rows: Child[] = view.found.skipped.map((group) =>
    disclosure(
      `${group.count} ${group.type}${group.count === 1 ? "" : "s"}`,
      `Their type, “${group.type}”, ${view.import.source === "wordpress" ? "comes from a WordPress plugin" : "is not a post or a page"}. Kaku imports posts and pages.`,
      group.titles.map((item) => `${item.title || "(untitled)"}, published ${formatDate(item.date)}`),
    ),
  );
  const byReason = new Map<string, typeof report.images.failed>();
  for (const image of report.images.failed) byReason.set(image.reason, [...(byReason.get(image.reason) ?? []), image]);
  let first = true;
  for (const [reason, images] of byReason) {
    rows.push(disclosure(plural(images.length, "image"), IMAGE_REASON[reason] ?? "", images.map((image) => `${shortAddress(image.url, view.found.oldOrigin)}${image.usedIn ? `, used in ${image.usedIn}` : ""}`), first));
    first = false;
  }
  const retryable = report.images.failed.filter((image) => RETRYABLE.has(image.reason)).length;
  if (report.images.failed.length > 0) {
    const retry = h(
      "button",
      {
        type: "button",
        class: "set-row-btn",
        disabled: retryable === 0,
        onclick: (event: MouseEvent) =>
          void busy(event.currentTarget as HTMLButtonElement, async () => {
            try {
              const retried = await withRecentSignIn(() => api.post(`/imports/${view.import.id}/retry-images`), "Copying images");
              if (!retried) return;
              await navigate(`/integrations/import/${view.import.source}/${view.import.id}`, { replace: true });
            } catch (error) {
              toast(errorMessage(error), "error");
            }
          }),
      },
      "Try again",
    );
    rows.push(h("div", { class: ["set-row", "imp-row-top-line"] }, h("span", { class: "set-hint" }, `${plural(report.images.failed.length, "image")} ${report.images.failed.length === 1 ? "was" : "were"} not copied`), retry));
  }
  if (rows.length === 0) return null;
  const total = view.found.skipped.reduce((sum, group) => sum + group.count, 0) + report.images.failed.length;
  return importGroup(`Skipped, ${plural(total, "item")}`, rows, report.images.failed.length > 0 ? "Each skipped image is now a line with its description, linked to the picture on the old site. Try again puts back each one it copies. To keep the others, upload them in Media and add them in the editor." : undefined);
}

function changedGroup(view: ImportView): HTMLElement | null {
  const { changed, unreadable, drafted } = view.report!;
  const draftedRows = Object.entries(DRAFTED_REASON).map(([reason, hint]) => {
    const titles = drafted.filter((item) => item.reason === reason).map((item) => item.title);
    return titles.length > 0 ? disclosure(plural(titles.length, "post"), hint, titles) : null;
  });
  const rows = [
    ...draftedRows,
    changed.length > 0 ? disclosure(plural(changed.length, "post"), "Plugin shortcodes such as [contact-form] were removed, because Kaku cannot run them. The rest of each post is as it was.", changed) : null,
    unreadable.length > 0 ? disclosure(plural(unreadable.length, "post"), "Their text could not be read, or is longer than the editor takes, so they came in empty. Copy the text over from the old site.", unreadable) : null,
  ];
  const total = changed.length + unreadable.length + drafted.length;
  return total > 0 ? importGroup(`Changed, ${plural(total, "post")}`, rows) : null;
}

function redirectsGroup(view: ImportView): HTMLElement | null {
  const { redirects } = view.report!;
  const total = redirects.items + redirects.categories;
  if (total === 0) return null;
  const more = total - redirects.list.length;
  // A plain link: the browser downloads the file with the session cookie, as the API answers it.
  const download = h("a", { class: "set-row-btn", href: `${apiConfig.base}/imports/${encodeURIComponent(view.import.id)}/redirects.csv`, download: "" }, "Download all as CSV");
  return importGroup(
    "Redirects made",
    [
      h(
        "table",
        { class: ["tbl", "imp-table", "rd-table"] },
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Old address"), h("th", { scope: "col" }, "New address"))),
        h("tbody", {}, redirects.list.map((redirect) => h("tr", {}, h("td", {}, redirect.from), h("td", {}, redirect.to)))),
      ),
      h("div", { class: ["set-row", "imp-row-top-line"] }, h("span", { class: "set-hint" }, more > 0 ? `and ${more} more, all permanent (301)` : "All permanent (301)"), download),
    ],
    h("span", {}, "Old links reach the new addresses once your domain points at Kaku. See, search and remove them in ", h("a", { href: href("/settings/reading") }, "Settings › Reading › Redirects"), "."),
  );
}

export function doneScreen(view: ImportView): HTMLElement {
  if (!view.report) return importFrame(view.import.source, 5, [], [notice("This import has no report.", "info")]);
  const actions = [linkButton("Import another file", `/integrations/import/${view.import.source}`, { kind: "btn2" }), linkButton("View posts", "/posts")];
  return importFrame(view.import.source, 5, actions, [...headline(view), importedGroup(view), skippedGroup(view), changedGroup(view), redirectsGroup(view)]);
}
