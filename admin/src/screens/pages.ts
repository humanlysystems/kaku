// Pages (Pages mockup): each page with its address, status, the menus that link to it and when it
// was last changed.

import { formatDayMonth } from "../components/format";
import { type Column, entryListScreen, type EntryRow, type ListLookups } from "../components/lists-entries";
import { statusPill } from "../components/ui";
import { h } from "../dom";
import { href, type Screen } from "../router";

type MenuLinks = ListLookups["menus"]["header"];

const linksTo = (items: MenuLinks, path: string): boolean => items.some((item) => item.url === path || linksTo(item.children, path));

/** "Header", "Footer", "Header, footer" or a dash, as in the mockup. */
function menuPlaces(row: EntryRow, lookups: ListLookups): string {
  const places = [linksTo(lookups.menus.header, row.live_path) && "header", linksTo(lookups.menus.footer, row.live_path) && "footer"].filter((place): place is string => Boolean(place));
  const text = places.join(", ");
  return text ? text[0]!.toUpperCase() + text.slice(1) : "—";
}

const COLUMNS: Column[] = [
  { label: "Page", cell: (row) => h("th", { scope: "row" }, h("a", { class: "lists-title-link", href: href(`/pages/${row.id}`) }, h("span", { class: "lists-title" }, row.title || "Untitled"), h("span", { class: "lists-phone" }, row.live_path), h("span", { class: "lists-phone" }, formatDayMonth(row.updated_at)))) },
  { label: "Address", cell: (row) => h("td", { class: ["mono", "muted", "lists-wide"] }, row.live_path) },
  { label: "Status", cell: (row) => h("td", {}, statusPill(row.status)) },
  { label: "In menu", cell: (row, lookups) => h("td", { class: ["lists-menu", "lists-wide"] }, menuPlaces(row, lookups)) },
  { label: "Updated", cell: (row) => h("td", { class: ["muted", "lists-wide"] }, formatDayMonth(row.updated_at)) },
];

const screen: Screen = {
  rail: "pages",
  render: (context) =>
    entryListScreen(
      {
        type: "page",
        title: "Pages",
        many: "pages",
        one: "page",
        newLabel: "New page",
        newPath: "/pages/new",
        statuses: [
          { value: "all", label: "All" },
          { value: "published", label: "Published" },
          { value: "draft", label: "Drafts" },
        ],
        editPath: (row) => `/pages/${row.id}`,
        filters: false,
        columns: COLUMNS,
        note: "Pages have no date, section or tags, and each has its own address such as /now. They open in the same editor as posts; their Publish step asks for the menu place and width instead. To show a page under another one, drag it right in Appearance › Menus.",
      },
      context,
    ),
};

export default screen;
