// A page's place in the header and footer menus (PublishPage mockup). Menus link by address, so a page
// is "in" a menu when an item points at its path. Changes are written when the page is published, so
// a menu never links to a page that is not on the site.

import { api } from "../api";
import { h, uid } from "../dom";
import { markUnsent } from "../idle";

export interface MenuItem {
  label: string;
  url: string;
  children: MenuItem[];
}

export interface Menus {
  header: MenuItem[];
  footer: MenuItem[];
}

const FIRST = "first";
const LAST = "last";

const contains = (items: MenuItem[], path: string): boolean => items.some((item) => item.url === path || contains(item.children, path));

const withoutPath = (items: MenuItem[], path: string): MenuItem[] => items.filter((item) => item.url !== path).map((item) => ({ ...item, children: withoutPath(item.children, path) }));

/** Points every item for the old path at the new one, keeping the labels people chose. */
const repointed = (items: MenuItem[], from: string, to: string): MenuItem[] => items.map((item) => ({ ...item, url: item.url === from ? to : item.url, children: repointed(item.children, from, to) }));

function placed(items: MenuItem[], item: MenuItem, position: string): MenuItem[] {
  if (position === FIRST) return [item, ...items];
  const after = position === LAST ? items.length - 1 : Number(position);
  return [...items.slice(0, after + 1), item, ...items.slice(after + 1)];
}

export interface MenuPlace {
  element: HTMLElement;
  /** Writes the menus that changed; `path` and `label` are the page's after publishing. */
  apply: (path: string, label: string) => Promise<void>;
}

function checkbox(label: string, checked: boolean): { element: HTMLElement; input: HTMLInputElement } {
  const input = h("input", { type: "checkbox", class: "ed-check-input", checked });
  return { element: h("label", { class: "ed-check" }, input, h("span", {}, label)), input };
}

export function menuPlaceField(menus: Menus, currentPath: string): MenuPlace {
  const header = checkbox("Header menu", contains(menus.header, currentPath));
  const footer = checkbox("Footer menu", contains(menus.footer, currentPath));
  const others = menus.footer.map((item, index) => ({ item, index })).filter(({ item }) => item.url !== currentPath);
  const ownIndex = menus.footer.findIndex((item) => item.url === currentPath);
  const before = ownIndex > 0 ? others.filter(({ index }) => index < ownIndex).pop() : undefined;
  const startPosition = ownIndex === 0 ? FIRST : before ? String(before.index) : LAST;
  const selectId = uid("footer-position");
  const position = h(
    "select",
    { id: selectId, class: ["inp", "ed-menu-pos-select"] },
    h("option", { value: FIRST, selected: startPosition === FIRST }, "First"),
    others.map(({ item, index }) => h("option", { value: String(index), selected: startPosition === String(index) }, `After ${item.label}`)),
    h("option", { value: LAST, selected: startPosition === LAST }, "Last"),
  );
  const positionRow = h("div", { class: "ed-menu-pos" }, h("span", { class: "ed-menu-pos-row" }, h("label", { for: selectId }, "Position in footer"), position));
  const syncPosition = () => (positionRow.hidden = !footer.input.checked);
  footer.input.addEventListener("change", syncPosition);
  syncPosition();
  const shown = () => JSON.stringify([header.input.checked, footer.input.checked, footer.input.checked && position.value]);
  const atFirst = shown();
  for (const control of [header.input, footer.input, position]) control.addEventListener("change", () => markUnsent(header.input, shown() !== atFirst));
  const element = h(
    "fieldset",
    { class: "ed-fieldset" },
    h("legend", { class: "ed-legend" }, "Menu place"),
    header.element,
    footer.element,
    positionRow,
    h("span", { class: "hint" }, "Menus can also be reordered in Appearance › Menus."),
  );

  async function apply(path: string, label: string): Promise<void> {
    const item: MenuItem = { label, url: path, children: [] };
    const nextHeader = header.input.checked ? (contains(menus.header, currentPath) ? repointed(menus.header, currentPath, path) : [...menus.header, item]) : withoutPath(menus.header, currentPath);
    // The footer is rebuilt from the other items, so the chosen position always holds.
    const footerOthers = withoutPath(menus.footer, currentPath);
    const positionIndex = position.value === FIRST || position.value === LAST ? position.value : String(others.findIndex(({ index }) => String(index) === position.value));
    const existingLabel = menus.footer.find((entry) => entry.url === currentPath)?.label;
    const nextFooter = footer.input.checked ? placed(footerOthers, { ...item, label: existingLabel ?? label }, positionIndex) : footerOthers;
    if (JSON.stringify(nextHeader) !== JSON.stringify(menus.header)) await api.put("/menus/header", { items: nextHeader, was: { items: menus.header } });
    if (JSON.stringify(nextFooter) !== JSON.stringify(menus.footer)) await api.put("/menus/footer", { items: nextFooter, was: { items: menus.footer } });
    menus.header = nextHeader;
    menus.footer = nextFooter;
  }

  return { element, apply };
}
