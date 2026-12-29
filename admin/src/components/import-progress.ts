// Step 4, Import (ImportProgress mockup): the step under way with its share done and the time left,
// then every step with its state. The run happens on the server; this screen only asks how it stands.

import { api } from "../api";
import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { clockTime } from "./format";
import { alreadyHereIn, commentsSkippedText, failedImages, type ImportReport, type ImportView, importFrame, importGroup, newSectionsText, plural, progressBar } from "./import-parts";
import { busy, button, errorMessage, toast } from "./ui";

const STEP_TITLE: Record<string, string> = {
  items: "Posts and pages",
  tags: "Tags and sections",
  comments: "Comments",
  images: "Copy images into Media",
  redirects: "Redirects from old addresses",
  publish: "Publish to your site",
};

/** The heading over the bar: what the run is doing now. */
const NOW_DOING: Record<string, string> = {
  items: "Adding posts and pages",
  comments: "Adding comments",
  images: "Copying images",
  redirects: "Making redirects",
  publish: "Publishing to your site",
};

const STATE_WORD = { done: "Done. ", running: "In progress. ", waiting: "Waiting. " } as const;

/** "about 5 minutes left", from how long the step has taken for the share done so far. */
function timeLeft(report: ImportReport): string {
  if (!report.stepStartedAt || report.percent <= 0 || report.percent >= 100) return "";
  const spent = Date.now() - Date.parse(report.stepStartedAt);
  const minutes = Math.max(1, Math.round((spent / report.percent) * (100 - report.percent) / 60_000));
  return ` · about ${plural(minutes, "minute")} left`;
}

/** Missing at the old address, or from the uploaded zip. */
const NOT_FOUND = new Set(["not_found", "not_in_file"]);

function stepDetail(view: ImportView, step: ImportReport["steps"][number]): string {
  const { report, found } = view;
  if (!report) return "";
  const alreadyHere = alreadyHereIn(found).count;
  const notImported = [...(alreadyHere > 0 ? [`${alreadyHere} already here`] : []), ...(found.leftOut?.length ? [`${found.leftOut.length} left out`] : []), ...found.skipped.map((group) => `${group.count} ${group.type} ${group.count === 1 ? "post" : "posts"} not imported`)];
  switch (step.key) {
    case "items":
      return [`${step.detail?.done ?? 0} of ${step.detail?.total ?? 0} added`, ...notImported].join("; ");
    case "tags": {
      const created = report.sections.created;
      return created.length > 0 ? `${plural(report.tags, "tag")}, and ${newSectionsText(created)}` : plural(report.tags, "tag");
    }
    case "comments": {
      if (step.state === "waiting") return "Waiting";
      const why = commentsSkippedText(report.commentsSkipped, "progress");
      return `${report.comments} of ${found.comments} added${why ? `; ${why}` : ""}`;
    }
    case "images": {
      if (step.state === "waiting") return "Waiting";
      const missing = failedImages(report, NOT_FOUND);
      return `${report.images.copied} of ${report.images.total} copied${missing > 0 ? `, ${missing} not found${step.state === "running" ? " so far" : ""}` : ""}`;
    }
    case "redirects":
      return step.state === "waiting" ? "Waiting" : plural(report.redirects.items + report.redirects.categories, "redirect");
    case "publish": {
      const together = `${plural(report.items.livePosts, "post")} and ${plural(report.items.livePages, "page")} go live together`;
      return step.state === "waiting" ? `Waiting. ${together}` : together;
    }
    default:
      return "";
  }
}

function stepMark(state: "done" | "running" | "waiting"): HTMLElement {
  return state === "done" ? h("span", { class: ["imp-mark", "imp-mark-done"] }, icon("check", 12, 3)) : h("span", { class: ["imp-mark", `imp-mark-${state}`], "aria-hidden": "true" });
}

function stepRow(view: ImportView, step: ImportReport["steps"][number]): HTMLElement {
  const title = STEP_TITLE[step.key] ?? step.key;
  const percent = step.detail && step.detail.total > 0 ? Math.round((step.detail.done / step.detail.total) * 100) : 0;
  return h(
    "div",
    { class: ["set-row", "imp-step-row"] },
    stepMark(step.state),
    h(
      "span",
      { class: ["set-label", "imp-grow", step.state === "waiting" && "imp-waiting"] },
      h("span", {}, h("span", { class: "vh" }, STATE_WORD[step.state]), title),
      h("span", { class: "set-hint" }, stepDetail(view, step)),
      step.state === "running" && step.detail ? progressBar(percent, { label: title }, true) : null,
    ),
  );
}

function readRow(view: ImportView): HTMLElement {
  const { found } = view;
  const parts = [plural(found.posts.published + found.posts.drafts, "post"), plural(found.pages.published + found.pages.drafts, "page"), plural(found.comments, "comment"), plural(found.tags, "tag")];
  const categories = found.categories.filter((category) => category.name).length;
  if (categories > 0) parts.push(plural(categories, "category", "categories"));
  if (found.authors.length > 0) parts.push(plural(found.authors.length, "author"));
  return h("div", { class: ["set-row", "imp-step-row"] }, stepMark("done"), h("span", { class: ["set-label", "imp-grow"] }, h("span", {}, h("span", { class: "vh" }, "Done. "), "Read the file"), h("span", { class: "set-hint" }, parts.join(", "))));
}

export function progressScreen(view: ImportView): HTMLElement {
  const report = view.report!;
  const current = report.steps.find((step) => step.state === "running");
  const headingId = uid("overall");
  const stopping = view.import.status === "stopping";
  const heading = stopping ? "Stopping" : NOW_DOING[current?.key ?? "items"] ?? "Importing";
  const started = view.import.startedAt ? `Started at ${clockTime(view.import.startedAt)}${timeLeft(report)}` : "";
  const overall = h(
    "section",
    { class: "imp-overall", "aria-labelledby": headingId },
    h("div", { class: "imp-overall-head" }, h("h2", { id: headingId }, heading), h("span", {}, `${report.percent}%`)),
    progressBar(report.percent, { labelledBy: headingId }),
    h("span", { class: "set-hint" }, started),
  );
  const stop = button(
    "Stop import",
    (event) => {
      void busy(event.currentTarget as HTMLButtonElement, () => api.post(`/imports/${view.import.id}/stop`).catch((error: unknown) => toast(errorMessage(error), "error")));
    },
    { kind: "btn2", disabled: stopping },
  );
  const steps: Child[] = [readRow(view), ...report.steps.map((step) => stepRow(view, step))];
  return importFrame(view.import.source, 4, [stop], [
    overall,
    importGroup(
      "Steps",
      steps,
      "The import runs on your Cloudflare account, so it keeps going if you close this page. To see where it is when you come back, choose Import on any source in Tools › Import. Nothing goes live until every step is done. Stop keeps what is already imported and lists it.",
    ),
  ]);
}
