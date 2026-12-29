// Posts (Posts and PostsPaged mockups): every post with its section, category, status and date.

import { entryDate } from "../components/format";
import { type Column, entryListScreen, type EntryRow, type ListLookups, PINNED_FILTER, pinnedLabel } from "../components/lists-entries";
import { statusPill } from "../components/ui";
import { h } from "../dom";
import { href, type Screen } from "../router";

/** A scheduled post opens on its schedule. */
const editPath = (row: EntryRow): string => (row.scheduled_for ? `/posts/${row.id}?open=schedule` : `/posts/${row.id}`);

/** The section's name from Appearance; authors cannot read it, so they see the address part. */
const sectionName = (row: EntryRow, lookups: ListLookups): string => (row.section ? (lookups.sections.find((section) => section.path === row.section)?.name ?? row.section.replace(/^\//, "")) : "");

const titleLine = (row: EntryRow): HTMLElement => h("span", { class: "lists-title-line" }, h("span", { class: "lists-title" }, row.title || "Untitled"), row.pinned ? pinnedLabel() : null);

const COLUMNS: Column[] = [
  {
    label: "Title",
    className: "lists-col-title",
    cell: (row) =>
      h("th", { scope: "row" }, h("a", { class: "lists-title-link", href: href(editPath(row)) }, titleLine(row), h("span", { class: "lists-path" }, row.live_path), h("span", { class: "lists-phone" }, entryDate(row)))),
  },
  { label: "Section", className: "lists-col-section", cell: (row, lookups) => h("td", { class: "lists-wide" }, sectionName(row, lookups)) },
  { label: "Category", className: "lists-col-category", cell: (row) => h("td", { class: "lists-wide" }, row.category ?? "") },
  { label: "Status", className: "lists-col-status", cell: (row) => h("td", {}, statusPill(row.status)) },
  { label: "Date", className: "lists-col-date", cell: (row) => h("td", { class: ["lists-date", "lists-wide"] }, entryDate(row)) },
];

const screen: Screen = {
  rail: "posts",
  render: (context) =>
    entryListScreen(
      {
        type: "post",
        title: "Posts",
        many: "posts",
        one: "post",
        newLabel: "New post",
        newPath: "/posts/new",
        statuses: [
          { value: "all", label: "All" },
          { value: "published", label: "Published" },
          { value: "draft", label: "Drafts" },
          { value: "scheduled", label: "Scheduled" },
          { value: PINNED_FILTER, label: "Pinned" },
        ],
        editPath,
        filters: true,
        columns: COLUMNS,
        note: "Posts are listed newest first: drafts by their last edit, scheduled posts by the time they are set for. A scheduled post opens on its schedule, where it can be moved, cancelled or published now. A pinned post shows first in its section and on the home page; here it keeps its place by date.",
      },
      context,
    ),
};

export default screen;
