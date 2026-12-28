// Notes (Notes, NotesWriting and NotesOverLimit mockups): the quick box above the list of notes, with
// status filters and search (docs/design.md, "Admin at /ctrl"). Edit opens a note in the box.

import { api } from "../api";
import { entryDate } from "../components/format";
import { type Column, entryListScreen, type EntryList, type EntryRow, PINNED_FILTER, pinnedLabel } from "../components/lists-entries";
import { itemActions } from "../components/item-actions";
import { noteBox } from "../components/note-box";
import { confirmDialog, statusPill, toast } from "../components/ui";
import { h } from "../dom";
import { href, type Screen, screenGuard, untilLeft } from "../router";
import { refreshRail } from "../shell";

/** "6 published, 2 drafts", as the Notes mockup's heading line. */
function summary(counts: EntryList["counts"]): string {
  const published = counts.published ?? 0;
  const drafts = counts.draft ?? 0;
  const scheduled = counts.scheduled ?? 0;
  return [`${published} published`, `${drafts} ${drafts === 1 ? "draft" : "drafts"}`, ...(scheduled ? [`${scheduled} scheduled`] : [])].join(", ");
}

const DELETE_TEXT: Record<EntryRow["status"], string> = {
  draft: "The note goes to the bin.",
  scheduled: "The note’s schedule is cancelled and it goes to the bin.",
  published: "The note comes off the site and goes to the bin.",
};

/** A published or scheduled note is taken down first, since only a draft goes straight to the bin. */
async function deleteNote(row: EntryRow): Promise<boolean> {
  const stillHere = screenGuard();
  const asks = (status: EntryRow["status"]) => confirmDialog({ title: "Delete this note?", text: DELETE_TEXT[status], confirm: "Delete", danger: true });
  if (!(await asks(row.status))) return false;
  // What it is now: it may have gone live, or been taken down, since the list was read.
  const read = await untilLeft(api.get<{ entry: { version: number; status: EntryRow["status"] } }>(`/entries/${row.id}`), stillHere);
  if (!read || !stillHere()) return false;
  const { entry } = read;
  const isDraft = entry.status === "draft";
  if (entry.status !== row.status && !isDraft && !(await asks(entry.status))) return false;
  if (!isDraft) await api.post(`/entries/${row.id}/unpublish`, { version: entry.version });
  await api.delete(`/entries/${row.id}`);
  toast("Note deleted");
  return true;
}

function columns(open: (id: string) => Promise<unknown>, reload: () => Promise<unknown>): Column[] {
  const editHref = (row: EntryRow) => href(`/notes?edit=${row.id}`);
  /** Edit and Delete exclude each other: a note opened while it is deleted could not be saved. */
  const actions = (row: EntryRow, cell: HTMLElement) => itemActions(`note/${row.id}`, cell, reload);
  const opener = (row: EntryRow, cell: () => HTMLElement) => (event: MouseEvent) => {
    event.preventDefault();
    void actions(row, cell())(null, () => open(row.id));
  };
  return [
    {
      label: "Note",
      className: "notes-col-note",
      cell: (row) => {
        const cell: HTMLElement = h(
          "th",
          { scope: "row" },
          h("a", { class: "lists-title-link", href: editHref(row), onclick: opener(row, () => cell) }, h("span", { class: ["lists-title-line", "notes-title-line"] }, h("span", { class: ["lists-title", "notes-title"] }, row.label || "Empty note"), row.pinned ? pinnedLabel() : null), h("span", { class: "lists-path" }, row.live_path)),
        );
        actions(row, cell);
        return cell;
      },
    },
    { label: "Tags", className: "notes-col-tags", cell: (row) => h("td", { class: "notes-tags" }, (row.tags ?? []).join(", ")) },
    { label: "Status", className: "notes-col-status", cell: (row) => h("td", {}, statusPill(row.status)) },
    { label: "Date", className: "notes-col-date", cell: (row) => h("td", { class: "lists-date" }, entryDate(row)) },
    {
      label: h("span", { class: "vh" }, "Actions"),
      className: "notes-col-actions",
      cell: (row) => {
        const remove = h("button", { type: "button", class: ["note-act", "note-act-delete"], "aria-label": `Delete note ${row.live_path}` }, "Delete");
        remove.addEventListener("click", () => void run(remove, async () => (await deleteNote(row)) && (await reload())));
        const cell: HTMLElement = h("td", { class: "notes-actions" }, h("a", { class: "note-act", href: editHref(row), "aria-label": `Edit note ${row.live_path}`, onclick: opener(row, () => cell) }, "Edit"), remove);
        const run = actions(row, cell);
        return cell;
      },
    },
  ];
}

const screen: Screen = {
  rail: "notes",
  render: (context) => {
    let reload = async (): Promise<void> => undefined;
    const box = noteBox({ onChanged: () => void reload() });
    const open = (id: string) => untilLeft(box.edit(id));
    const editing = context.query.get("edit");
    // Under the same lock as the row: a note opened from a link could be deleted below while it loads.
    if (editing) void itemActions(`note/${editing}`, h("span", {}), () => reload())(null, () => open(editing));
    return entryListScreen(
      {
        type: "note",
        title: "Notes",
        many: "notes",
        one: "note",
        summary,
        before: box.element,
        firstHint: "Your first note starts in the box above.",
        connect: (load) => (reload = load),
        statuses: [
          { value: "all", label: "All" },
          { value: "published", label: "Published" },
          { value: "draft", label: "Drafts" },
          { value: "scheduled", label: "Scheduled" },
          { value: PINNED_FILTER, label: "Pinned" },
        ],
        filters: false,
        columns: columns(open, () => (void refreshRail(), reload())),
        note: "Drafts come first, then published notes, newest first. Edit opens the note in the box above. A pinned note shows first on the notes page; here it keeps its place by date.",
      },
      context,
    );
  },
};

export default screen;
