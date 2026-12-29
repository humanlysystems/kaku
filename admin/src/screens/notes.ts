// Notes (Notes, NotesWriting and NotesOverLimit mockups): the quick box above the list of notes, with
// status filters, search and the trash (docs/design.md, "Admin at /ctrl"). Edit opens a note in the box.

import { entryDate } from "../components/format";
import { type Column, entryListScreen, type EntryList, type EntryRow, PINNED_FILTER, pinnedLabel } from "../components/lists-entries";
import { itemActions } from "../components/item-actions";
import { noteBox } from "../components/note-box";
import { statusPill } from "../components/ui";
import { h } from "../dom";
import { href, type Screen, untilLeft } from "../router";

/** "6 published, 2 drafts", as the Notes mockup's heading line. */
function summary(counts: EntryList["counts"]): string {
  const published = counts.published ?? 0;
  const drafts = counts.draft ?? 0;
  const scheduled = counts.scheduled ?? 0;
  return [`${published} published`, `${drafts} ${drafts === 1 ? "draft" : "drafts"}`, ...(scheduled ? [`${scheduled} scheduled`] : [])].join(", ");
}

const editPath = (row: EntryRow): string => `/notes?edit=${row.id}`;

function columns(open: (id: string) => Promise<unknown>, reload: () => Promise<unknown>): Column[] {
  /** Opening a note and moving it to the trash exclude each other: a note opened meanwhile could not be saved. */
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
          h("a", { class: "lists-title-link", href: href(editPath(row)), onclick: opener(row, () => cell) }, h("span", { class: ["lists-title-line", "notes-title-line"] }, h("span", { class: ["lists-title", "notes-title"] }, row.label || "Empty note"), row.pinned ? pinnedLabel() : null), h("span", { class: "lists-path" }, row.live_path), h("span", { class: "lists-phone" }, entryDate(row))),
        );
        actions(row, cell);
        return cell;
      },
    },
    { label: "Tags", className: "notes-col-tags", cell: (row) => h("td", { class: ["notes-tags", "lists-wide"] }, (row.tags ?? []).join(", ")) },
    { label: "Status", className: "notes-col-status", cell: (row) => h("td", {}, statusPill(row.status)) },
    { label: "Date", className: "notes-col-date", cell: (row) => h("td", { class: ["lists-date", "lists-wide"] }, entryDate(row)) },
  ];
}

const screen: Screen = {
  rail: "notes",
  render: (context) => {
    let reload = async (): Promise<void> => undefined;
    const box = noteBox({ onChanged: () => void reload() });
    const open = (id: string) => untilLeft(box.edit(id));
    const editing = context.query.get("edit");
    // Under the same lock as the row: a note opened from a link could be moved to the trash below while it loads.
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
        editPath,
        openHere: (row) => open(row.id),
        columns: columns(open, () => reload()),
        note: "Drafts come first, then published notes, newest first. Edit opens the note in the box above. A pinned note shows first on the notes page; here it keeps its place by date.",
      },
      context,
    );
  },
};

export default screen;
