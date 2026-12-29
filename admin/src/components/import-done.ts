// Step 5, Done (ImportDone mockup): what was imported, what was skipped and why, what was changed,
// and the redirects made. A stopped import shows the same lists for what it imported before Stop.

import { api, apiConfig } from "../api";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { href, navigateFromHere } from "../router";
import { fileSize, formatDate } from "./format";
import { alreadyHereIn, commentsSkippedText, countRow, failedImages, type ImportView, importFrame, importGroup, listing, plural, publishedAndDrafts, sectionsText } from "./import-parts";
import { withRecentSignIn } from "./reauth";
import { busy, errorMessage, linkButton, notice, toast } from "./ui";

/** Why an image was not copied, as the done screen says it, by the reason the server stored. */
const IMAGE_REASON: Record<string, string> = {
  not_found: "Not found at the old address: the old site answered 404.",
  timeout: "The old site did not answer within 30 seconds.",
  failed: "The old site answered with an error.",
  not_in_file: "Not found in the export file.",
  refused: "The address is not a public https address, or it redirects elsewhere, so Kaku did not fetch it.",
  too_large: "Larger than 10 MB, the most Kaku copies.",
  not_image: "The file is not an image Kaku can show.",
  over_limit: "Past the 2,000 images Kaku copies from one import.",
  no_origin: "The export does not say the old site’s address, so Kaku could not fetch it.",
};

/** Why a published item came in as a draft, by the reason the server stored. */
const DRAFTED_REASON: Record<string, { one: string; many: string }> = {
  password: {
    one: "It had a password on the old site, so it came in as a draft. Publish it when it may be public.",
    many: "They had a password on the old site, so they came in as drafts. Publish each one when it may be public.",
  },
  members: {
    one: "It was for members or paid subscribers on the old site, so it came in as a draft. Publish it when it may be public.",
    many: "They were for members or paid subscribers on the old site, so they came in as drafts. Publish each one when it may be public.",
  },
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

/** Everything in the file that is not in Kaku because of this import, as the Skipped group lists it. */
const skippedCount = ({ found, report }: ImportView): number =>
  found.skipped.reduce((sum, group) => sum + group.count, 0) + alreadyHereIn(found).count + (found.leftOut?.length ?? 0) + (report ? failedImages(report) : 0);

function headline(view: ImportView): Child[] {
  const { report } = view;
  const finished = view.import.finishedAt;
  const minutes = view.import.startedAt && finished ? Math.max(1, Math.round((Date.parse(finished) - Date.parse(view.import.startedAt)) / 60_000)) : null;
  const skipped = skippedCount(view);
  const status = view.import.status;
  const when = finished ? `${finishedAt.format(new Date(finished))}${minutes ? `, after ${plural(minutes, "minute")}` : ""}. ` : "";
  const counts = `${plural(report?.items.posts ?? 0, "post")} and ${plural(report?.items.pages ?? 0, "page")} are in Kaku${skipped > 0 ? `, and ${plural(skipped, "item")} ${skipped === 1 ? "was" : "were"} skipped` : ""}.`;
  const published = (report?.items.publishedPosts ?? 0) + (report?.items.publishedPages ?? 0);
  // Try again after a stopped import copies its images and publishes nothing new.
  const isStillDrafts = status === "done" && Boolean(report?.retried) && (report?.items.live ?? 0) > published;
  const live = isStillDrafts ? " Posts that were drafts are still drafts." : status === "done" ? (published > 0 ? " The published ones are live on your site." : "") : published > 0 ? " Some may already be live; the rest are drafts." : " Nothing went live; they are drafts.";
  const title = isStillDrafts ? "Images copied" : status === "done" ? "Import finished" : status === "stopped" ? "Import stopped" : "Import stopped after an error";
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
  const redirectParts = [report.redirects.items > 0 ? plural(report.redirects.items, "post or page", "posts and pages") : "", report.redirects.categories > 0 ? plural(report.redirects.categories, "category page") : ""].filter(Boolean);
  return importGroup("Imported", [
    countRow("Posts", publishedAndDrafts(report.items.publishedPosts, report.items.posts - report.items.publishedPosts), `${report.items.posts} of ${postsFound}`),
    pagesFound > 0 ? countRow("Pages", publishedAndDrafts(report.items.publishedPages, report.items.pages - report.items.publishedPages), `${report.items.pages} of ${pagesFound}`) : null,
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
  const alreadyHere = alreadyHereIn(view.found);
  if (alreadyHere.count > 0) {
    const titles = alreadyHere.titles.map((title) => title || "(untitled)");
    const more = alreadyHere.count - titles.length;
    rows.unshift(disclosure(`${alreadyHere.count} already here`, "An earlier import added these. They were left as they are.", more > 0 ? [...titles, `and ${more} more`] : titles));
  }
  const leftOut = view.found.leftOut ?? [];
  if (leftOut.length > 0) rows.unshift(disclosure(`${leftOut.length} left out`, "You chose to leave these out, because they may already be on your site.", leftOut));
  const failed = failedImages(report);
  // Every reason has its row, also one whose images are all past the listed ones.
  const byReason = new Map<string, typeof report.images.failed>(Object.keys(report.images.failedByReason).map((reason) => [reason, []]));
  for (const image of report.images.failed) byReason.set(image.reason, [...(byReason.get(image.reason) ?? []), image]);
  let first = true;
  for (const [reason, images] of byReason) {
    const count = report.images.failedByReason[reason] ?? images.length;
    const lines = images.map((image) => `${shortAddress(image.url, view.found.oldOrigin)}${image.usedIn ? `, used in ${image.usedIn}` : ""}`);
    rows.push(disclosure(plural(count, "image"), IMAGE_REASON[reason] ?? "", count > images.length ? [...lines, `and ${count - images.length} more`] : lines, first));
    first = false;
  }
  // The server refuses to try the images of an import that ended in an error.
  const canRetry = view.import.status !== "failed" && failedImages(report, RETRYABLE) > 0;
  if (failed > 0) {
    const retry = h(
      "button",
      {
        type: "button",
        class: "set-row-btn",
        disabled: !canRetry,
        onclick: (event: MouseEvent) =>
          void busy(event.currentTarget as HTMLButtonElement, async () => {
            const go = navigateFromHere();
            try {
              const retried = await withRecentSignIn(() => api.post(`/imports/${view.import.id}/retry-images`), "Copying images");
              if (!retried) return;
              await go(`/tools/import/${view.import.source}/${view.import.id}`, { replace: true });
            } catch (error) {
              toast(errorMessage(error), "error");
            }
          }),
      },
      "Try again",
    );
    rows.push(h("div", { class: ["set-row", "imp-row-top-line"] }, h("span", { class: "set-hint" }, `${plural(failed, "image")} ${failed === 1 ? "was" : "were"} not copied`), retry));
  }
  if (rows.length === 0) return null;
  return importGroup(`Skipped, ${plural(skippedCount(view), "item")}`, rows, failed > 0 ? `Each skipped image is now a line with its description, linked to the picture on the old site. ${canRetry ? "Try again puts back each one it copies. To keep the others," : "To keep them,"} upload them in Media and add them in the editor.` : undefined);
}

/** The Changed lists hold both kinds of entry. */
const postsAndPages = (count: number): string => plural(count, "post or page", "posts and pages");

function changedGroup(view: ImportView): HTMLElement | null {
  const { changed, unreadable, drafted } = view.report!;
  const draftedRows = Object.entries(DRAFTED_REASON).map(([reason, hint]) => {
    const titles = drafted.filter((item) => item.reason === reason).map((item) => item.title);
    return titles.length > 0 ? disclosure(postsAndPages(titles.length), titles.length === 1 ? hint.one : hint.many, titles) : null;
  });
  const rows = [
    ...draftedRows,
    changed.length > 0 ? disclosure(postsAndPages(changed.length), `Plugin shortcodes such as [contact-form] were removed, because Kaku cannot run them. The rest ${changed.length === 1 ? "" : "of each one "}is as it was.`, changed) : null,
    unreadable.length > 0 ? disclosure(postsAndPages(unreadable.length), `${unreadable.length === 1 ? "Its" : "Their"} text could not be read, or is longer than the editor takes, so ${unreadable.length === 1 ? "it" : "they"} came in empty. Copy the text over from the old site.`, unreadable) : null,
  ];
  const total = changed.length + unreadable.length + drafted.length;
  return total > 0 ? importGroup(`Changed, ${postsAndPages(total)}`, rows) : null;
}

/** Redirects a stopped import made and never published: they answer nothing and are not under Settings. */
function inactiveText(inactive: number, total: number): string {
  if (total === 1) return "This redirect is not active, because the import stopped before it was published.";
  return `${inactive === total ? "These redirects are" : `${inactive} of these redirects ${inactive === 1 ? "is" : "are"}`} not active, because the import stopped before ${inactive === 1 ? "it was" : "they were"} published.`;
}

function redirectsGroup(view: ImportView): HTMLElement | null {
  const { redirects } = view.report!;
  const total = redirects.items + redirects.categories;
  if (total === 0) return null;
  const more = total - redirects.list.length;
  // A plain link: the browser downloads the file with the session cookie, as the API answers it.
  const download = h("a", { class: "set-row-btn", href: `${apiConfig.base}/imports/${encodeURIComponent(view.import.id)}/redirects.csv` }, "Download all as CSV");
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
    redirects.inactive > 0 ? inactiveText(redirects.inactive, total) : h("span", {}, "Old links reach the new addresses once your domain points at Kaku. See, search and remove them in ", h("a", { href: href("/settings/reading") }, "Settings › Reading › Redirects"), "."),
  );
}

export function doneScreen(view: ImportView): HTMLElement {
  if (!view.report) return importFrame(view.import.source, 5, [], [notice("This import has no report.", "info")]);
  const actions = [linkButton("Import another file", `/tools/import/${view.import.source}`, { kind: "btn2" }), linkButton("View posts", "/posts")];
  return importFrame(view.import.source, 5, actions, [...headline(view), importedGroup(view), skippedGroup(view), changedGroup(view), redirectsGroup(view)]);
}
