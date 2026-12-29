// What the import screens share (ImportUpload, ImportPreview, ImportProgress and ImportDone
// mockups): the answer of GET /imports/:id, the frame with "← Tools", the title and the five
// steps, and the rows of a card with a label, a line under it and a value on the right.

import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { pageHead } from "./ui";
import { href } from "../router";

export const IMPORT_SOURCE_NAMES = { wordpress: "WordPress", ghost: "Ghost", tumblr: "Tumblr", medium: "Medium", substack: "Substack", blogger: "Blogger" } as const;
export type ImportSourceName = keyof typeof IMPORT_SOURCE_NAMES;
export const isImportSource = (value: string): value is ImportSourceName => Object.hasOwn(IMPORT_SOURCE_NAMES, value);

export interface MayBeHere {
  seq: number;
  kind: "post" | "page";
  title: string;
  status: "published" | "draft";
  date: string;
  here: { entryId: string; title: string; isDraft: boolean; importedAt: string };
}

export interface ImportFound {
  fileName: string;
  fileBytes: number;
  fileLabel: string;
  oldOrigin: string | null;
  posts: { published: number; drafts: number };
  pages: { published: number; drafts: number };
  tags: number;
  categories: { name: string; posts: number }[];
  authors: { key: string; name: string; login: string; posts: number; pages: number }[];
  images: { count: number; bytes: number | null; place: string | null };
  comments: number;
  skipped: { type: string; count: number; titles: { title: string; date: string }[]; comments?: number }[];
  /** Items an earlier import added; this one leaves them out. Imports made with Kaku 1.1.0 and before have no such list. */
  alreadyHere?: { count: number; titles: string[] };
  /** Items with the title of something an earlier import added; the owner says what to do with each. */
  mayBeHere?: MayBeHere[];
  /** Titles of those the owner left out; the counts above are without them. */
  leftOut?: string[];
  example: { from: string; to: string } | null;
}

/** The items left out because an earlier import added them. */
export const alreadyHereIn = (found: ImportFound) => found.alreadyHere ?? { count: 0, titles: [] };

export interface ImportReport {
  items: { posts: number; pages: number; total: number; added: number; live: number; livePosts: number; livePages: number; publishedPosts: number; publishedPages: number };
  retried: boolean;
  tags: number;
  tagsTrimmed: number;
  /** Section names: those that existed and took imported posts, then those the import made. */
  sections: { existing: string[]; created: string[] };
  comments: number;
  commentsSkipped: ({ reason: "skipped_type"; type: string; count: number } | { reason: "empty" | "over_limit"; count: number; limit?: number })[];
  images: { total: number; copied: number; bytes: number; waiting: number; failed: { url: string; usedIn: string; reason: string }[]; failedByReason: Record<string, number> };
  redirects: { items: number; categories: number; taken: number; inactive: number; list: { from: string; to: string }[] };
  changed: string[];
  unreadable: string[];
  /** Items published on the old site that came in as drafts: password-protected, or for members only. */
  drafted: { title: string; reason: "password" | "members" }[];
  steps: { key: string; state: "done" | "running" | "waiting"; detail: { done: number; total: number } | null }[];
  percent: number;
  stepStartedAt: string | null;
}

export interface ImportView {
  import: { id: string; source: ImportSourceName; status: "ready" | "running" | "stopping" | "stopped" | "done" | "failed"; fileName: string; fileBytes: number; step: string; error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null };
  found: ImportFound;
  options: { sections: { value: string; label: string }[]; defaultSections: Record<string, string>; users: { id: string; name: string; you: boolean }[] } | null;
  report: ImportReport | null;
  pollMs: number;
}

const STEPS = ["Source", "Upload", "Preview", "Import", "Done"] as const;

/** The five steps, with those before `current` (counted from 1) ticked. Done ticks itself too. */
export function importSteps(current: number): HTMLElement {
  const items: Child[] = [];
  STEPS.forEach((label, index) => {
    const number = index + 1;
    const done = number < current || (number === current && number === STEPS.length);
    if (index > 0) items.push(h("li", { class: "imp-step-line", "aria-hidden": "true" }));
    items.push(
      h(
        "li",
        { class: ["imp-step", done && "imp-step-done", number === current && "imp-step-current"], "aria-current": number === current ? "step" : undefined },
        done ? h("span", { class: "imp-step-mark" }, icon("check", 12, 3)) : h("span", { class: "imp-step-mark", "aria-hidden": "true" }, String(number)),
        label,
        done ? h("span", { class: "vh" }, ", done") : null,
      ),
    );
  });
  return h("ol", { class: "imp-steps", "aria-label": "Import steps" }, items);
}

/** The page frame: back link, title with the screen's buttons, the steps, then the screen's sections. */
export function importFrame(source: ImportSourceName, step: number, actions: Child[], main: Child[]): HTMLElement {
  return h("div", { class: "int-stack" }, h("a", { class: "int-back", href: href("/tools") }, "← Tools"), pageHead(`Import from ${IMPORT_SOURCE_NAMES[source]}`, { actions }), importSteps(step), h("div", { class: "imp-main" }, main));
}

/** A titled card, as the mockups' grey heading over a white card, with an optional note under it. */
export function importGroup(title: Child, rows: Child[], note?: Child, options: { radiogroup?: boolean } = {}): HTMLElement {
  const headingId = uid("imp");
  return h(
    "section",
    { class: "set-group", "aria-labelledby": headingId },
    h("h2", { class: "set-group-title", id: headingId }, title),
    h("div", { class: "set-card", ...(options.radiogroup ? { role: "radiogroup", "aria-labelledby": headingId } : {}) }, rows),
    note ? h("p", { class: "set-note" }, note) : null,
  );
}

/** A row with a label, a line under it, and a value on the right. */
export const countRow = (label: string, hint: string, value: string): HTMLElement =>
  h("div", { class: "set-row" }, h("span", { class: "set-label" }, h("span", {}, label), hint ? h("span", { class: "set-hint" }, hint) : null), h("span", { class: "imp-count" }, value));

/** "136 published, 6 drafts", leaving out a zero. */
export function publishedAndDrafts(published: number, drafts: number): string {
  const parts = [published > 0 || drafts === 0 ? `${published} published` : "", drafts > 0 ? `${drafts} ${drafts === 1 ? "draft" : "drafts"}` : ""];
  return parts.filter(Boolean).join(", ");
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** How many images were not copied, for these reasons or for any. The report lists only the first ones. */
export const failedImages = ({ images }: ImportReport, reasons?: ReadonlySet<string>): number =>
  Object.entries(images.failedByReason).reduce((sum, [reason, count]) => (!reasons || reasons.has(reason) ? sum + count : sum), 0);

/** "a, b and c". */
export function listing(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** A progress bar drawn through the CSSOM, as the CSP allows no style attributes. */
export function progressBar(percent: number, label: { labelledBy?: string; label?: string }, small = false): HTMLElement {
  const fill = h("span", { class: "imp-bar-fill" });
  fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  return h(
    "span",
    { class: ["imp-bar", small && "imp-bar-small"], role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(percent), "aria-labelledby": label.labelledBy, "aria-label": label.label },
    fill,
  );
}

/** "the new section Making", or "the new sections Making and Travel". */
export const newSectionsText = (names: string[]): string => `the new ${names.length === 1 ? "section" : "sections"} ${listing(names)}`;

/** "Blog, Notes and the new section Making": the sections imported posts went to. */
export const sectionsText = (sections: ImportReport["sections"]): string =>
  listing([...sections.existing, ...(sections.created.length ? [newSectionsText(sections.created)] : [])]);

/**
 * Why comments were not added, one clause per reason: "7 were on the skipped recipes" on the done
 * screen, "7 were on the recipe posts" while the import runs, as the two mockups word it.
 */
export function commentsSkippedText(skipped: ImportReport["commentsSkipped"], wording: "done" | "progress"): string {
  const were = (count: number) => `${count} ${count === 1 ? "was" : "were"}`;
  return skipped
    .map((skip) => {
      if (skip.reason === "skipped_type") return `${were(skip.count)} on the ${wording === "done" ? `skipped ${skip.type}s` : `${skip.type} posts`}`;
      if (skip.reason === "empty") return `${were(skip.count)} empty`;
      return `${were(skip.count)} past the ${(skip.limit ?? 0).toLocaleString("en-GB")} comments one import adds`;
    })
    .join("; ");
}
