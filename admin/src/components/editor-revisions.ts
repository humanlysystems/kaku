// Revisions (EditorRevisions mockup): the list of saved revisions beside the chosen one, with the
// changes since then marked, and Restore.

import { api } from "../api";
import { h, replace, uid } from "../dom";
import { type BlockChange, diffBodies, diffWords } from "./editor-diff";
import { changeNodes, wordNodes } from "./editor-diff-view";
import { type RevisionSnapshot, type RevisionSummary, revisionTime } from "./editor-types";
import { busy, button, errorMessage, notice, skeleton } from "./ui";

export interface CurrentText {
  title: string;
  subtitle: string;
  body: string;
  version: number;
}

export interface RevisionsOptions {
  entryId: string;
  kind: "post" | "page";
  current: () => CurrentText;
  /** When the revision the live copy was made from was saved, to mark it. */
  publishedCopyAt: string | null;
  onBack: () => void;
  onRestore: (revision: RevisionSummary) => Promise<void>;
}

/** Kept in step with KEEP.revisionsPerEntry on the server. */
export const KEPT_REVISIONS = 50;

/** The revision a publication was made from: the newest one saved at or before it. */
function publishedRevisionId(revisions: RevisionSummary[], publishedAt: string | null): string | null {
  if (!publishedAt) return null;
  return revisions.find((revision) => revision.saved_at <= publishedAt)?.id ?? null;
}

/** The comparison is of text, so a picture is named only where one was added, removed or changed. */
const isUnchangedImage = (change: BlockChange): boolean => change.kind === "same" && change.block.kind === "image";

function revisionView(snapshot: RevisionSnapshot, current: CurrentText): HTMLElement {
  return h(
    "article",
    { class: ["ed-writing", "ed-rev-article"] },
    h("h1", { class: "ed-d-title" }, wordNodes(diffWords(snapshot.title ?? "", current.title), "both")),
    snapshot.subtitle || current.subtitle ? h("p", { class: "ed-d-subtitle" }, wordNodes(diffWords(snapshot.subtitle ?? "", current.subtitle), "both")) : null,
    changeNodes(diffBodies(snapshot.body_json ?? "", current.body).filter((change) => !isUnchangedImage(change)), "both"),
    h("p", { class: "ed-rev-legend" }, h("span", { class: "ed-legend-ins" }, "Underlined green"), " was added after this revision; ", h("span", { class: "ed-legend-del" }, "struck red"), " was removed."),
  );
}

export function revisionsPanel(options: RevisionsOptions): HTMLElement {
  const titleId = uid("revisions");
  const main = h("div", { class: "ed-rev-main" }, h("div", { class: ["ed-writing", "ed-rev-article", "late"], "aria-busy": "true" }, skeleton("80%", 40), skeleton("100%"), skeleton("92%"), skeleton("60%")));
  const list = h("ol", { class: "ed-rev-list" });
  const aside = h(
    "aside",
    { class: "ed-rev-aside", "aria-labelledby": titleId },
    h("h2", { class: "ed-rev-title", id: titleId }, "Revisions"),
    list,
    h("p", { class: "ed-rev-note" }, `Kaku keeps the last ${KEPT_REVISIONS} revisions of each ${options.kind}. Restoring one makes it the newest revision, so nothing is lost; it is not published until you publish.`),
  );
  let revisions: RevisionSummary[] = [];
  let selectedId = "";

  const banner = (revision: RevisionSummary, isCurrent: boolean): HTMLElement => {
    const when = revisionTime(revision.saved_at);
    const restore = button("Restore this revision", () => void busy(restore, () => options.onRestore(revision)));
    return h(
      "div",
      { class: "ed-rev-banner", role: "status" },
      isCurrent ? h("span", {}, "This is the current text.") : h("span", {}, "Viewing the revision from ", h("strong", {}, when.charAt(0).toLowerCase() + when.slice(1)), ". Changes since then are marked."),
      h("span", { class: "ed-rev-actions" }, button("Back to editing", options.onBack, { kind: "btn2" }), isCurrent ? null : restore),
    );
  };

  async function select(revision: RevisionSummary): Promise<void> {
    selectedId = revision.id;
    drawList();
    const current = options.current();
    try {
      const { revision: full } = await api.get<{ revision: { snapshot: RevisionSnapshot } }>(`/entries/${options.entryId}/revisions/${revision.id}`);
      if (selectedId !== revision.id) return;
      replace(main, banner(revision, revision.version === current.version), revisionView(full.snapshot, current));
    } catch (error) {
      replace(main, notice(errorMessage(error), "danger"));
    }
  }

  function drawList(): void {
    const current = options.current();
    const publishedId = publishedRevisionId(revisions, options.publishedCopyAt);
    replace(
      list,
      revisions.map((revision) =>
        h(
          "li",
          {},
          h(
            "button",
            { type: "button", class: "ed-rev-item", "aria-current": revision.id === selectedId ? "true" : undefined, onclick: () => void select(revision) },
            h(
              "span",
              { class: "ed-rev-when" },
              revisionTime(revision.saved_at),
              revision.version === current.version ? h("span", { class: ["pill", "pill-draft", "ed-rev-pill"] }, "Current") : revision.id === publishedId ? h("span", { class: ["pill", "pill-published", "ed-rev-pill"] }, "Published version") : null,
            ),
            h("span", { class: "ed-rev-who" }, revision.saved_by_name ?? "Someone"),
          ),
        ),
      ),
    );
  }

  void api
    .get<{ revisions: RevisionSummary[] }>(`/entries/${options.entryId}/revisions`)
    .then((data) => {
      revisions = data.revisions;
      if (revisions.length === 0) return replace(main, notice("No revisions yet. One is kept each time the entry is saved."), button("Back to editing", options.onBack, { kind: "btn2" }));
      // The newest revision is the current text; the one before it is the useful first comparison.
      void select(revisions[1] ?? revisions[0]!);
    })
    .catch((error: unknown) => replace(main, notice(errorMessage(error), "danger")));

  return h("div", { class: "ed-rev" }, main, aside);
}
