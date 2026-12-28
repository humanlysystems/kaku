// When someone else saved first (EditorConflict mockup): the parts that differ, side by side, and a
// choice between keeping this version and taking theirs. Publishing waits until it is settled.

import { type Child, h } from "../dom";
import { type BlockChange, diffBodies, diffWords } from "./editor-diff";
import { type DiffSide, changeNodes, wordNodes } from "./editor-diff-view";
import { revisionTime } from "./editor-types";
import { busy, button } from "./ui";

export interface ComparedText {
  title: string;
  subtitle: string;
  body: string;
}

export interface ConflictOptions {
  kind: "post" | "page";
  mine: ComparedText;
  theirs: ComparedText;
  /** Who saved the newer version, when known. */
  theirName: string | null;
  savedAt: string;
  onKeepMine: () => Promise<void>;
  onUseTheirs: () => Promise<void>;
}

function differingParts(mine: ComparedText, theirs: ComparedText, body: BlockChange[], side: DiffSide): Child[] {
  const parts: Child[] = [];
  if (mine.title !== theirs.title) parts.push(h("p", { class: "ed-conf-label" }, "Title"), h("p", { class: "ed-d-p" }, wordNodes(diffWords(theirs.title, mine.title), side)));
  if (mine.subtitle !== theirs.subtitle) parts.push(h("p", { class: "ed-conf-label" }, "Subtitle"), h("p", { class: "ed-d-p" }, wordNodes(diffWords(theirs.subtitle, mine.subtitle), side)));
  parts.push(changeNodes(body.filter((change) => change.kind !== "same"), side));
  return parts;
}

export function conflictPanel(options: ConflictOptions): HTMLElement {
  const name = options.theirName ?? "Someone";
  const firstName = options.theirName?.split(" ")[0];
  const when = revisionTime(options.savedAt);
  // "Before" is their saved copy and "after" is this one, so each side marks only its own words.
  const body = diffBodies(options.theirs.body, options.mine.body);
  const changedBlocks = body.filter((change) => change.kind !== "same").length;
  const textDiffers = changedBlocks > 0 || options.mine.title !== options.theirs.title || options.mine.subtitle !== options.theirs.subtitle;
  const side = (heading: string, sub: string, which: DiffSide) =>
    h(
      "section",
      { class: "ed-conf-card" },
      h("h2", { class: "ed-conf-card-title" }, heading),
      h("span", { class: "ed-conf-card-sub" }, sub),
      h("div", { class: ["ed-writing", "ed-conf-text"] }, textDiffers ? differingParts(options.mine, options.theirs, body, which) : h("p", { class: "ed-d-p" }, "The text is the same in both; only the settings differ.")),
    );
  const keep = button("Keep my version", () => void busy(keep, options.onKeepMine));
  const useTheirs = button(firstName ? `Use ${firstName}’s version` : "Use the saved version", () => void busy(useTheirs, options.onUseTheirs), { kind: "btn2" });
  return h(
    "div",
    { class: "ed-conf" },
    h(
      "div",
      { class: "ed-conf-alert", role: "alert" },
      h("span", {}, h("strong", {}, `${name} saved a newer version at ${when.replace(/^Today, /, "")}`), " while you were editing, so your last change was not saved. Compare the two and choose which to keep."),
    ),
    h("h1", { class: "ed-conf-title" }, `${options.mine.title || "Untitled"}: compare versions`),
    h("p", { class: "ed-conf-sub" }, changedBlocks === 1 ? `Only the paragraph that differs is shown. Settings such as the cover, tags or excerpt can differ as well.` : `Only the parts that differ are shown. Settings such as the cover, tags or excerpt can differ as well.`),
    h("div", { class: "ed-conf-cols" }, side(`Saved by ${name}`, `${when} · the newest saved version`, "before"), side("Your version", "Not saved yet", "after")),
    h(
      "div",
      { class: "ed-conf-actions" },
      keep,
      useTheirs,
      h("span", { class: "ed-conf-note" }, `Your version was never saved, so if you use ${firstName ? `${firstName}’s` : "the saved one"} it is gone. ${firstName ? `${firstName}’s` : "The saved"} version is already in Revisions either way. Publishing waits until this is settled.`),
    ),
  );
}
