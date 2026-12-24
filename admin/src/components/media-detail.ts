// The selected file's panel (Media mockup): preview, size, alt text, its address with Copy, where it
// is used, and Move to trash or Restore. A file in use cannot go to the trash; the panel says why.

import { api } from "../api";
import { h, replace, uid } from "../dom";
import { href } from "../router";
import { can, session } from "../session";
import { entryEditPath, entryLinkText, type LinkedEntryType } from "./entry-links";
import { fileSize } from "./format";
import { mediaPreview, type MediaRow } from "./media-grid";
import { busy, errorMessage, toast } from "./ui";

const ALT_SAVE_PAUSE_MS = 600;
const PREVIEW_SIZES = "340px";
/** How long a trashed file is kept (docs/design.md, "Media storage"). */
export const TRASH_DAYS = 30;

interface UsedIn {
  ref_kind: "working" | "publication" | "revision" | "site_version" | "menu" | "setting";
  ref_id: string;
  title: string | null;
  type: LinkedEntryType | null;
}

export interface DetailActions {
  /** Called after the file moved to or from the trash, so the grid reloads. */
  moved: () => void;
}

/** Authors may change only their own uploads; owners and editors may change any (the server checks too). */
export const mayChange = (item: MediaRow): boolean => can("editOthers") || item.uploaded_by === session.me?.id;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function metaLine(item: MediaRow): string {
  const size = item.width && item.height ? ` · ${item.width} × ${item.height}` : "";
  return `${item.folder}/ · ${fileSize(item.bytes)}${size}`;
}

function altField(item: MediaRow): HTMLElement {
  const id = uid("alt");
  let timer = 0;
  let saved = item.alt;
  const save = async () => {
    window.clearTimeout(timer);
    const alt = input.value.trim();
    if (alt === saved) return;
    try {
      await api.put(`/media/${item.id}`, { alt });
      saved = alt;
      item.alt = alt;
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  };
  const input = h("textarea", {
    id,
    class: "media-alt",
    rows: 2,
    maxlength: 500,
    value: item.alt,
    readonly: !mayChange(item),
    oninput: () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void save(), ALT_SAVE_PAUSE_MS);
    },
    onblur: () => void save(),
  });
  return h("div", { class: "media-field" }, h("label", { for: id }, "Alt text"), input);
}

function linkField(item: MediaRow): HTMLElement {
  const input = h("input", { type: "text", readonly: true, value: item.url, "aria-label": "Link to this file", class: "media-link" });
  const copy = async () => {
    const address = new URL(item.url, session.config?.siteOrigin || location.origin).href;
    try {
      await navigator.clipboard.writeText(address);
      toast("Address copied.");
    } catch {
      input.select();
      toast("Copying did not work here; the address is selected instead.", "error");
    }
  };
  return h("div", { class: "media-field" }, h("span", {}, "Link"), h("span", { class: "media-link-row" }, input, h("button", { type: "button", class: "media-copy", onclick: () => void copy() }, "Copy")));
}

/** "2 posts", "1 page", or "3 places" when the kinds are mixed. */
function entryCount(entries: UsedIn[]): string {
  const types = new Set(entries.map((entry) => entry.type));
  const type = types.size === 1 ? [...types][0] : null;
  return plural(entries.length, type ?? "place");
}

/** Why the file cannot go to the trash yet, built from what still refers to it. */
function inUseReason(entries: UsedIn[], refs: UsedIn[]): string {
  const revisions = refs.filter((ref) => ref.ref_kind === "revision").length;
  const versions = refs.filter((ref) => ref.ref_kind === "site_version").length;
  const settings = refs.filter((ref) => ref.ref_kind === "menu" || ref.ref_kind === "setting").length;
  const kept = [revisions && plural(revisions, "earlier revision"), versions && plural(versions, "kept site version")].filter(Boolean).join(" and ");
  const parts = [
    kept && `${entries.length ? "Also kept" : "Kept"} by ${kept}.`,
    settings && "Also used in a menu or the site settings.",
    "It can go to trash only once nothing refers to it, including revisions and kept site versions.",
    entries.length && `Remove it from the ${entryCount(entries)} above first${kept ? "; it stays until the revisions and site versions that use it are gone too." : "."}`,
  ];
  return parts.filter(Boolean).join(" ");
}

/** Working and published copies of the same entry count once. */
function entriesUsing(refs: UsedIn[]): UsedIn[] {
  const seen = new Map<string, UsedIn>();
  for (const ref of refs) if ((ref.ref_kind === "working" || ref.ref_kind === "publication") && ref.type && !seen.has(ref.ref_id)) seen.set(ref.ref_id, ref);
  return [...seen.values()];
}

function usedInList(entries: UsedIn[]): HTMLElement {
  if (!entries.length) return h("div", { class: "media-used" }, h("span", { class: "media-used-title" }, "Not used in any post, page or project"));
  return h(
    "div",
    { class: "media-used" },
    h("span", { class: "media-used-title" }, `Used in ${entryCount(entries)}`),
    entries.map((entry) => h("a", { class: "media-used-link", href: href(entryEditPath(entry.type ?? "post", entry.ref_id)) }, entryLinkText(entry.type ?? "post", entry.title))),
  );
}

function trashControl(item: MediaRow, entries: UsedIn[], refs: UsedIn[], actions: DetailActions): HTMLElement | null {
  if (!mayChange(item)) return null;
  if (item.trashed_at) {
    const restoreFile = async () => {
      await api.post(`/media/${item.id}/restore`);
      toast("Restored.");
      actions.moved();
    };
    const restore = h("button", { type: "button", class: "btn2", onclick: () => void busy(restore, restoreFile) }, "Restore");
    return h("div", { class: "media-trash" }, restore, h("span", { class: "hint" }, `Files in the trash are removed for good after ${TRASH_DAYS} days unless something uses them again.`));
  }
  const reasonId = uid("trash-why");
  const inUse = refs.length > 0;
  // The server refuses a file in use with 409 and says why; busy() shows that message as a toast.
  const trashFile = async () => {
    await api.delete(`/media/${item.id}`);
    toast("Moved to trash.");
    actions.moved();
  };
  const trash = h("button", { type: "button", class: "media-trash-button", disabled: inUse, "aria-describedby": inUse ? reasonId : undefined, onclick: () => void busy(trash, trashFile) }, "Move to trash");
  return h("div", { class: "media-trash" }, trash, inUse ? h("span", { class: "hint", id: reasonId }, inUseReason(entries, refs)) : null);
}

/** Draws the panel for `item`; where it is used is filled in once the server answers. */
export function mediaDetail(item: MediaRow, actions: DetailActions): HTMLElement {
  const usage = h("div", { class: "media-usage-holder" }, h("span", { class: "hint" }, "Checking where it is used…"));
  void api
    .get<{ usedIn: UsedIn[] }>(`/media/${item.id}`)
    .then(({ usedIn }) => {
      const entries = entriesUsing(usedIn);
      replace(usage, usedInList(entries), trashControl(item, entries, usedIn, actions));
    })
    .catch((error: unknown) => replace(usage, h("span", { class: "hint" }, errorMessage(error))));
  return h(
    "aside",
    { class: ["panel", "media-detail"], "aria-label": "Selected file" },
    mediaPreview(item, "media-preview", PREVIEW_SIZES, item.alt),
    h("div", { class: "media-name" }, h("span", { class: "media-filename" }, item.filename), h("span", { class: "media-meta" }, metaLine(item))),
    altField(item),
    linkField(item),
    usage,
  );
}
