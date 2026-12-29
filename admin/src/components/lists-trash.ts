// The trash of Posts, Notes, Pages and Projects (gallery-trash-publish mockup): Move to trash with an Undo, and the
// Trash view with Restore, Delete for good and Empty trash. Restore brings an entry back as a draft, as in WordPress;
// Undo puts it back as it was.

import { api, query } from "../api";
import { h } from "../dom";
import { screenGuard } from "../router";
import { refreshRail } from "../shell";
import { formatDayMonth, stillLinked } from "./format";
import { itemActions } from "./item-actions";
import { type PagerOptions, pager } from "./lists-pager";
import type { EntryStatus } from "./lists-entries";
import { TRASH_DAYS } from "./media-detail";
import { button, busy, confirmDialog, errorMessage, toast } from "./ui";

/** The Trash chip's value in the address and in the list request. */
export const TRASH_FILTER = "trash";

export type EntryKind = "post" | "note" | "page" | "project";

/** The screen's name and its nouns: "Posts", "post", "posts". */
export interface EntryWords {
  type: EntryKind;
  title: string;
  one: string;
  many: string;
}

export interface TrashedRow {
  id: string;
  title: string;
  label?: string;
  public_path: string;
  deleted_at: string;
  was: EntryStatus;
}

export interface TrashList {
  entries: TrashedRow[];
  total: number;
  /** When the server read the list; Empty trash leaves what came after it. */
  asOf: string;
}

type Reload = () => Promise<unknown>;

const DAY_MS = 86_400_000;
const WAS_TEXT: Record<EntryStatus, string> = { published: "published", scheduled: "scheduled", draft: "a draft" };

/** What a list calls an entry; a note has no title, only its text. */
export const nameOf = (words: EntryWords, row: { title: string; label?: string }): string => (words.type === "note" ? row.label || "Empty note" : row.title || "Untitled");

async function undoMove(words: EntryWords, id: string, was: EntryStatus, reload: Reload): Promise<void> {
  try {
    const { status, live } = await api.post<{ status: EntryStatus; live: boolean }>(`/entries/${id}/untrash`, { undo: true });
    const place = status === "published" ? (live ? ", and on your site again." : ". The site updates in a moment.") : status === was ? "." : " as a draft.";
    toast(`Back in ${words.title}${place}`);
    await reload();
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** Moves an entry to the trash and offers Undo. `reload` reads the list again, if its screen is still open. */
export async function moveToTrash(words: EntryWords, row: { id: string; title: string; label?: string }, reload: Reload): Promise<void> {
  const stillHere = screenGuard();
  const again = async () => {
    void refreshRail();
    if (stillHere()) await reload();
  };
  const { was, live, linkedFrom } = await api.delete<{ was: EntryStatus; live: boolean; linkedFrom: string[] }>(`/entries/${row.id}`);
  const linked = stillLinked(linkedFrom);
  const moved = linked ? `“${nameOf(words, row)}” moved to trash.${linked}` : was === "published" ? `Moved to trash. ${live ? "It is off your site." : "The site updates in a moment."}` : "Moved to trash.";
  toast(moved, "info", () => void undoMove(words, row.id, was, again));
  await again();
}

const startOfDay = (time: number): number => new Date(time).setHours(0, 0, 0, 0);

function movedText(row: TrashedRow): string {
  const moved = Date.parse(row.deleted_at);
  const day = startOfDay(moved) === startOfDay(Date.now()) ? "today" : formatDayMonth(row.deleted_at);
  return `Moved ${day}, was ${WAS_TEXT[row.was]}`;
}

/** At least one: the clean-up runs every few minutes, so an entry past its time is about to go. */
function daysLeftText(row: TrashedRow): string {
  const days = Math.max(1, Math.ceil((Date.parse(row.deleted_at) + TRASH_DAYS * DAY_MS - Date.now()) / DAY_MS));
  return `${days} ${days === 1 ? "day" : "days"} left`;
}

const FINAL = "You can’t undo this.";

function trashedItem(words: EntryWords, row: TrashedRow, reload: Reload): HTMLElement {
  const name = nameOf(words, row);
  const restore = async () => {
    await api.post(`/entries/${row.id}/untrash`, {});
    toast(`“${name}” is back in ${words.title} as a draft.`);
    void refreshRail();
    await reload();
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete this ${words.one} for good?`, text: `“${name}” will be deleted for good. ${FINAL}`, confirm: "Delete for good", danger: true }))) return;
    await api.delete(`/entries/${row.id}/trash`);
    toast("Deleted for good.");
    await reload();
  };
  const back = button("Restore", () => void run(back, restore), { kind: "btn2" });
  const drop = h("button", { type: "button", class: "trash-delete", onclick: () => void run(drop, remove) }, "Delete for good");
  back.setAttribute("aria-label", `Restore ${name}`);
  drop.setAttribute("aria-label", `Delete ${name} for good`);
  const element = h(
    "li",
    {},
    h("div", { class: "trash-what" }, h("b", {}, name), row.public_path),
    h("div", { class: "trash-what" }, movedText(row), h("br", {}), daysLeftText(row)),
    h("div", { class: "trash-actions" }, back, drop),
  );
  const run = itemActions(`${words.type}/${row.id}`, element, reload);
  return element;
}

/** The Trash view under the chips. */
export function trashView(words: EntryWords, list: TrashList, reload: Reload, pages: PagerOptions | null = null): HTMLElement[] {
  if (!list.total) return [h("div", { class: ["trash-list", "trash-empty"] }, "The trash is empty.")];
  const empty = button(
    "Empty trash",
    () =>
      void busy(empty, async () => {
        const count = `${list.total} ${list.total === 1 ? words.one : words.many}`;
        if (!(await confirmDialog({ title: "Empty the trash?", text: `${count} will be deleted for good. ${FINAL}`, confirm: "Empty trash", danger: true }))) return;
        await api.delete(`/entries/trash${query({ type: words.type, until: list.asOf })}`);
        toast("Trash emptied.");
        await reload();
      }),
    { kind: "btn2" },
  );
  return [
    h("div", { class: "trash-note" }, h("span", {}, `${words.title} in the trash are deleted for good after ${TRASH_DAYS} days.`), empty),
    h("ul", { class: "trash-list" }, list.entries.map((row) => trashedItem(words, row, reload))),
    ...[pages && pager(pages)].filter((part): part is HTMLElement => Boolean(part)),
  ];
}
