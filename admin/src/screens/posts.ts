// Posts (Posts and PostsPaged mockups): every post with its section, category, status and date.

import { entryDate } from "../components/format";
import { type Column, entryListScreen, type EntryRow, type ListLookups, PINNED_FILTER } from "../components/lists-entries";
import { statusPill } from "../components/ui";
import { h, s } from "../dom";
import { href, type Screen } from "../router";

/** The section's name from Appearance; authors cannot read it, so they see the address part. */
const sectionName = (row: EntryRow, lookups: ListLookups): string => (row.section ? (lookups.sections.find((section) => section.path === row.section)?.name ?? row.section.replace(/^\//, "")) : "");

/** The grey "Pinned" label beside a pinned post's title, with the mockup's pin. */
const pinnedLabel = (): HTMLElement =>
  h(
    "span",
    { class: ["pill", "pill-draft", "lists-pinned"] },
    s("svg", { "aria-hidden": "true", width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" }, s("path", { d: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z" })),
    "Pinned",
  );

const titleLine = (row: EntryRow): HTMLElement => h("span", { class: "lists-title-line" }, h("span", { class: "lists-title" }, row.title || "Untitled"), row.pinned ? pinnedLabel() : null);

const COLUMNS: Column[] = [
  {
    label: "Title",
    className: "lists-col-title",
    cell: (row) =>
      h("th", { scope: "row" }, h("a", { class: "lists-title-link", href: href(row.status === "scheduled" ? `/posts/${row.id}?open=schedule` : `/posts/${row.id}`) }, titleLine(row), h("span", { class: "lists-path" }, row.public_path))),
  },
  { label: "Section", className: "lists-col-section", cell: (row, lookups) => h("td", {}, sectionName(row, lookups)) },
  { label: "Category", className: "lists-col-category", cell: (row) => h("td", {}, row.category ?? "") },
  { label: "Status", className: "lists-col-status", cell: (row) => h("td", {}, statusPill(row.status)) },
  { label: "Date", className: "lists-col-date", cell: (row) => h("td", { class: "lists-date" }, entryDate(row)) },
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
        filters: true,
        columns: COLUMNS,
        note: "Posts are listed newest first: drafts by their last edit, scheduled posts by the time they are set for. A scheduled post opens on its schedule, where it can be moved, cancelled or published now. A pinned post shows first in its section and on the home page; here it keeps its place by date.",
      },
      context,
    ),
};

export default screen;
