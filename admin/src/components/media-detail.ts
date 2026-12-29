// The selected file's panel (Media mockup): preview, size, alt text, its address with Copy, where it
// is used, and Move to trash or Restore. A file in use cannot go to the trash; the panel says why.

import { MEDIA_LIMITS } from "../../../src/config";
import { api, apiConfig, ApiError } from "../api";
import { h, replace, uid } from "../dom";
import { markSaved, markUnsent, workSoFar } from "../idle";
import { href, router, screenGuard } from "../router";
import { can, session } from "../session";
import { entryEditPath, entryLinkText, type LinkedEntryType } from "./entry-links";
import { fileSize } from "./format";
import { itemActions } from "./item-actions";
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
  /** Called after the file moved to or from the trash, so the grid reloads. The buttons stay off until it has. */
  moved: () => Promise<void>;
}

/** Authors may change only their own uploads; owners and editors may change any (the server checks too). */
export const mayChange = (item: MediaRow): boolean => can("editOthers") || item.uploaded_by === session.me?.id;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function metaLine(item: MediaRow): string {
  const size = item.width && item.height ? ` · ${item.width} × ${item.height}` : "";
  return `${item.folder}/ · ${fileSize(item.bytes)}${size}`;
}

/** The alt text of one file on its way to the server. */
interface AltSave {
  /** The row the text belongs to, as the list holds it now. */
  item: MediaRow;
  /** The text in the box, which may still be waiting for a pause in the typing. */
  text: string;
  /** The work so far as `text` was typed, for markSaved. */
  textTyped: number;
  /** The text last handed over to be stored. */
  wanted: string;
  /** The text the server holds, or null while a failed save leaves that open. */
  stored: string | null;
  running: boolean;
  /**
   * Every text the server may hold unless someone else changed it: the one before the unsaved change, and the
   * ones sent since, as a save whose answer was lost may have been stored.
   */
  known: string[];
  /** The field on the page, marked as unsent until the text is stored. */
  field: HTMLTextAreaElement;
}

/**
 * Kept per file rather than per panel: a file can be left and opened again while its text is on its way,
 * and two panels saving at once could store the older text last. An entry goes once its text is stored.
 */
const altSaves = new Map<string, AltSave>();
// Text given up at the end of a session does not come back, or get stored, after the next sign-in.
router.forgetters.push(() => altSaves.clear());

/** The texts stored from this page, and when: a list asked for before that still brings the older text. */
const altsStored = new Map<string, { alt: string; turn: number }>();
let storeTurns = 0;
router.forgetters.push(() => altsStored.clear());

/** The point in time a list is asked for at, for takeAlts. */
export const altTurn = (): number => storeTurns;

/** Brings the rows of a list asked for at `turn` up to date with the texts this page has stored or is still storing. */
export function takeAlts(rows: MediaRow[], turn: number): void {
  for (const row of rows) {
    const waiting = altSaves.get(row.id);
    if (waiting) waiting.item = row;
    const stored = altsStored.get(row.id);
    if (stored && stored.turn > turn) row.alt = stored.alt;
  }
}

function altStored(save: AltSave): void {
  altSaves.delete(save.item.id);
  markUnsent(save.field, false);
  // Not the edit that was sent: a space typed at the end since then changes nothing that is stored.
  markSaved(save.textTyped);
}

/**
 * One save at a time, so the last text typed is the last one stored, also when it is the first one again.
 * `isRetry` marks failed text that is sent again unedited: the server then refuses it when someone else has
 * changed the text meanwhile, and it stays unsaved here until it is edited. Only the server's answer settles a
 * failed save: the list may have been read before it.
 */
async function storeAlt(save: AltSave, isRetry: boolean): Promise<void> {
  if (save.running) return;
  save.running = true;
  const failed = isRetry ? save.wanted : null;
  try {
    while (save.wanted !== save.stored && altSaves.get(save.item.id) === save) {
      const alt = save.wanted;
      save.stored = null;
      const [before = "", ...since] = save.known;
      // Each text once, the latest sent last: only the ones sent longest ago drop out.
      const others = since.filter((one) => one !== alt).slice((alt === before ? 1 : 2) - MEDIA_LIMITS.altTextsKnown);
      save.known = alt === before ? [before, ...others] : [before, ...others, alt];
      try {
        await api.put(`/media/${save.item.id}`, { alt, ...(alt === failed ? { was: save.known } : {}) });
        save.stored = save.item.alt = alt;
        altsStored.set(save.item.id, { alt, turn: ++storeTurns });
        save.known = [alt];
      } catch (error) {
        if (alt === failed && error instanceof ApiError && error.status === 409) {
          // Text typed since then is an edit, which goes out as it is.
          if (save.wanted !== alt) continue;
          return;
        }
        toast(errorMessage(error), "error");
        // Text typed since then has had no try of its own.
        if (save.wanted === alt) return;
      }
    }
    // Text typed since then is still waiting for a pause in the typing.
    if (altSaves.get(save.item.id) === save && save.text.trim() === save.wanted) altStored(save);
  } finally {
    save.running = false;
  }
}

function altField(item: MediaRow): HTMLElement {
  const id = uid("alt");
  let timer = 0;
  const waiting = altSaves.get(item.id);
  /** Recorded at once: the panel may be drawn again, with a new box, before the typing pauses. */
  const record = () => {
    if (!session.me) return;
    const current = altSaves.get(item.id) ?? { item, text: item.alt, textTyped: -1, wanted: item.alt, stored: item.alt, running: false, known: [item.alt], field: input };
    altSaves.set(item.id, Object.assign(current, { text: input.value, textTyped: workSoFar() }));
  };
  const save = () => {
    window.clearTimeout(timer);
    // The session is over: nothing can be stored, and nothing is kept for the next one.
    if (!session.me) return;
    // Not from this box, which may have been replaced since by one with newer text.
    const current = altSaves.get(item.id);
    if (!current) return;
    const wanted = current.text.trim();
    const isRetry = current.stored === null && wanted === current.wanted;
    current.wanted = wanted;
    void storeAlt(current, isRetry);
  };
  const input = h("textarea", {
    id,
    class: "media-alt",
    rows: 2,
    maxlength: 500,
    value: waiting?.text ?? item.alt,
    readonly: !mayChange(item),
    oninput: () => {
      record();
      window.clearTimeout(timer);
      timer = window.setTimeout(save, ALT_SAVE_PAUSE_MS);
    },
    onblur: save,
  });
  if (waiting) {
    Object.assign(waiting, { item, field: input });
    markUnsent(input, true, true);
  }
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

/** The file as uploaded, when the public one says less than it. A plain link: the browser downloads the file itself. */
function originalLink(item: MediaRow): HTMLElement | null {
  if (!item.has_original || !mayChange(item)) return null;
  return h(
    "div",
    { class: "media-original" },
    h("a", { class: "media-copy", href: `${apiConfig.base}/media/${item.id}/original` }, "Download original"),
    h("span", { class: "hint" }, "The original says where the photo was taken. The picture on your site does not."),
  );
}

/** "2 posts", "1 page", or "3 places" when the kinds are mixed. */
function entryCount(entries: UsedIn[]): string {
  const types = new Set(entries.map((entry) => entry.type));
  const type = types.size === 1 ? [...types][0] : null;
  return plural(entries.length, type ?? "place");
}

/** Why the file cannot go to the trash yet, built from what still refers to it. */
function inUseReason(entries: UsedIn[], refs: UsedIn[]): string {
  const parts = [
    refs.some((ref) => ref.ref_kind === "setting") && "Also used in the site settings or a profile.",
    "It can go to trash only once nothing refers to it, including kept site versions.",
    entries.length && `Remove it from the ${entryCount(entries)} above first.`,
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
  if (!entries.length) return h("div", { class: "media-used" }, h("span", { class: "media-used-title" }, can("editOthers") ? "Not used in any post, page or project" : "Not used in any post, page or project of yours"));
  return h(
    "div",
    { class: "media-used" },
    h("span", { class: "media-used-title" }, `Used in ${entryCount(entries)}`),
    entries.map((entry) => h("a", { class: "media-used-link", href: href(entryEditPath(entry.type ?? "post", entry.ref_id)) }, entryLinkText(entry.type ?? "post", entry.title))),
  );
}

function trashControl(item: MediaRow, entries: UsedIn[], refs: UsedIn[], actions: DetailActions): HTMLElement | null {
  if (!mayChange(item)) return null;
  const holder = h("div", { class: "media-trash" });
  const run = itemActions(`file/${item.id}`, holder, actions.moved);
  if (item.trashed_at) {
    const restoreFile = async () => {
      await api.post(`/media/${item.id}/restore`);
      toast("Restored.");
      await actions.moved();
    };
    const restore = h("button", { type: "button", class: "btn2", onclick: () => void run(restore, restoreFile) }, "Restore");
    replace(holder, restore, h("span", { class: "hint" }, `Files in the trash are removed for good after ${TRASH_DAYS} days unless something uses them again.`));
    return holder;
  }
  const reasonId = uid("trash-why");
  const inUse = refs.length > 0;
  // The server refuses a file in use with 409 and says why; busy() shows that message as a toast.
  const trashFile = async () => {
    await api.delete(`/media/${item.id}`);
    toast("Moved to trash.");
    await actions.moved();
  };
  const trash = h("button", { type: "button", class: "media-trash-button", disabled: inUse, "aria-describedby": inUse ? reasonId : undefined, onclick: () => void run(trash, trashFile) }, "Move to trash");
  replace(holder, trash, inUse ? h("span", { class: "hint", id: reasonId }, inUseReason(entries, refs)) : null);
  return holder;
}

/** Draws the panel for `item`; where it is used is filled in once the server answers. */
export function mediaDetail(item: MediaRow, actions: DetailActions): HTMLElement {
  const usage = h("div", { class: "media-usage-holder" }, h("span", { class: "hint" }, "Checking where it is used…"));
  const stillHere = screenGuard();
  void api
    .get<{ usedIn: UsedIn[] }>(`/media/${item.id}`)
    .then(({ usedIn }) => {
      // Buttons drawn after the screen was left would pass for those of the one open now (item-actions.ts).
      if (!stillHere()) return;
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
    originalLink(item),
    usage,
  );
}
