// Notes (Notes, NotesWriting and NotesOverLimit mockups): the quick box above the list of notes, with
// status filters and search (docs/design.md, "Admin at /ctrl"). Edit opens a note in the box.

import { api } from "../api";
import { entryDate } from "../components/format";
import { type Column, entryListScreen, type EntryList, type EntryRow, PINNED_FILTER, pinnedLabel } from "../components/lists-entries";
import { noteBox } from "../components/note-box";
import { busy, confirmDialog, statusPill, toast } from "../components/ui";
import { h } from "../dom";
import { href, type Screen } from "../router";
import { refreshRail } from "../shell";

/** "6 published, 2 drafts", as the Notes mockup's heading line. */
function summary(counts: EntryList["counts"]): string {
  const published = counts.published ?? 0;
  const drafts = counts.draft ?? 0;
  const scheduled = counts.scheduled ?? 0;
  return [`${published} published`, `${drafts} ${drafts === 1 ? "draft" : "drafts"}`, ...(scheduled ? [`${scheduled} scheduled`] : [])].join(", ");
}

/** A published or scheduled note is taken down first, since only a draft goes straight to the bin. */
async function deleteNote(row: EntryRow): Promise<void> {
  const confirmed = await confirmDialog({ title: "Delete this note?", text: row.status === "draft" ? "The note goes to the bin." : "The note comes off the site and goes to the bin.", confirm: "Delete", danger: true });
  if (!confirmed) return;
  if (row.status !== "draft") {
    const { entry } = await api.get<{ entry: { version: number } }>(`/entries/${row.id}`);
    await api.post(`/entries/${row.id}/${row.status === "published" ? "unpublish" : "unschedule"}`, { version: entry.version });
  }
  await api.delete(`/entries/${row.id}`);
  toast("Note deleted");
}

function columns(open: (id: string) => void, deleted: () => void): Column[] {
  const editHref = (row: EntryRow) => href(`/notes?edit=${row.id}`);
  const opener = (row: EntryRow) => (event: MouseEvent) => {
    event.preventDefault();
    open(row.id);
  };
  return [
    {
      label: "Note",
      className: "notes-col-note",
      cell: (row) =>
        h(
          "th",
          { scope: "row" },
          h("a", { class: "lists-title-link", href: editHref(row), onclick: opener(row) }, h("span", { class: ["lists-title-line", "notes-title-line"] }, h("span", { class: ["lists-title", "notes-title"] }, row.label || "Empty note"), row.pinned ? pinnedLabel() : null), h("span", { class: "lists-path" }, row.public_path)),
        ),
    },
    { label: "Tags", className: "notes-col-tags", cell: (row) => h("td", { class: "notes-tags" }, (row.tags ?? []).join(", ")) },
    { label: "Status", className: "notes-col-status", cell: (row) => h("td", {}, statusPill(row.status)) },
    { label: "Date", className: "notes-col-date", cell: (row) => h("td", { class: "lists-date" }, entryDate(row)) },
    {
      label: h("span", { class: "vh" }, "Actions"),
      className: "notes-col-actions",
      cell: (row) => {
        const remove = h("button", { type: "button", class: ["note-act", "note-act-delete"], "aria-label": `Delete note ${row.public_path}` }, "Delete");
        remove.addEventListener("click", () => void busy(remove, async () => (await deleteNote(row), deleted())));
        return h("td", { class: "notes-actions" }, h("a", { class: "note-act", href: editHref(row), "aria-label": `Edit note ${row.public_path}`, onclick: opener(row) }, "Edit"), remove);
      },
    },
  ];
}

const screen: Screen = {
  rail: "notes",
  render: (context) => {
    let reload = () => {};
    const box = noteBox({ onChanged: () => reload() });
    const open = (id: string) => void busy(null, () => box.edit(id));
    const editing = context.query.get("edit");
    if (editing) open(editing);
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
        columns: columns(open, () => (reload(), void refreshRail())),
        note: "Drafts come first, then published notes, newest first. Edit opens the note in the box above. A pinned note shows first on the notes page; here it keeps its place by date.",
      },
      context,
    );
  },
};

export default screen;
