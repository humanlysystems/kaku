// Appearance › Menus (AppearanceMenus mockup): where the header menu sits, the header and footer
// menus, and the footer's text, credit and social links.

import { h, uid } from "../dom";
import { menuList } from "./appearance-menu-list";
import { aside, columns, group, row, rowText } from "./appearance-parts";
import type { AppearanceSettings, AppearanceStore } from "./appearance-state";
import { menuPlacementIn, menuPlacesText, type MenuPlacement } from "./appearance-themes";
import { SOCIAL_PROFILES } from "./settings-social";
import { notice, segmented, switchRow } from "./ui";

const PLACEMENTS: { value: MenuPlacement; label: string }[] = [
  { value: "top", label: "Top" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "off", label: "Off" },
];

const PLACEMENT_WORDS: Record<Exclude<MenuPlacement, "off">, string> = { top: "across the top", left: "on the left", right: "on the right" };
const FOOTER_TEXT_MAX = 300;

function placementRow(store: AppearanceStore): HTMLElement {
  const label = rowText("Show the header menu", `Places in ${store.theme.label}: ${menuPlacesText(store.theme)}. Off makes the footer menu the site’s navigation.`, uid("ap-place"));
  const control = segmented("Show the header menu", menuPlacementIn(store.theme, store.appearance.menuPlacement), PLACEMENTS.filter(({ value }) => value === "off" || store.theme.menuPlaces.includes(value)));
  control.element.removeAttribute("aria-label");
  control.element.setAttribute("aria-labelledby", label.id);
  for (const input of control.inputs)
    input.addEventListener("change", () => {
      store.appearance.menuPlacement = control.value() as MenuPlacement;
      store.changed();
    });
  return row(label, control.element);
}

function switchSetting(store: AppearanceStore, key: "showCredit" | "showSocial", label: string, hint?: string): HTMLElement {
  const control = switchRow(label, store.appearance[key], hint);
  control.input.addEventListener("change", () => {
    store.appearance[key] = control.input.checked;
    store.changed();
  });
  control.element.classList.add("ap-row");
  return control.element;
}

function footerTextRow(store: AppearanceStore): HTMLElement {
  const input = h("input", { type: "text", class: ["inp", "ap-footer-text"], value: store.appearance.footerText, maxlength: FOOTER_TEXT_MAX });
  input.addEventListener("input", () => {
    store.appearance.footerText = input.value;
    store.changed();
  });
  return h("label", { class: "ap-row" }, h("span", { class: "ap-row-text" }, "Footer text"), input);
}

function whereMenusAppear(settings: AppearanceSettings, theme: AppearanceStore["theme"]): string {
  const placement = menuPlacementIn(theme, settings.menuPlacement);
  const header = placement === "off" ? "The header menu is off, so the footer menu is the site’s navigation." : `${theme.label} puts the header menu ${PLACEMENT_WORDS[placement]} and folds it into a menu button on phones.`;
  return `${header} The footer menu sits under every page. A menu item can point to a page, a section or any address.`;
}

/** Kaku warns when both menus are empty, since the site then has no navigation (docs/design.md, Themes). */
function emptyMenusWarning(store: AppearanceStore): HTMLElement {
  const holder = h("div", { class: "ap-menus-warning" });
  const draw = () => holder.replaceChildren(...(store.menus.header.length === 0 && store.menus.footer.length === 0 ? [notice("Both menus are empty, so visitors have no links to move around the site.", "warn", "warning")] : []));
  draw();
  store.onChange(draw);
  return holder;
}

/** Names the profiles that are filled in; with none the switch shows nothing yet, so only the place to add them. */
function socialHint(store: AppearanceStore): string {
  const names = SOCIAL_PROFILES.filter((profile) => store.saved.socialNetworks.includes(profile.network)).map((profile) => profile.label);
  return `The profiles in Settings › General${names.length ? `: ${names.join(", ")}` : ""}`;
}

export function menusTab(store: AppearanceStore): HTMLElement {
  const sections = store.sections.map((section) => ({ name: section.name, path: section.path }));
  const asideText = h("span", { class: "ap-aside-text" });
  const drawAside = () => (asideText.textContent = whereMenusAppear(store.appearance, store.theme));
  drawAside();
  store.onChange(drawAside);
  return columns(
    [
      emptyMenusWarning(store),
      group(
        "Header menu",
        [placementRow(store), menuList(store, "header", sections)],
        "Drag an item by its handle, or use its up and down buttons. In the header menu, drag an item right to put it under the one above, and left to take it back out; with the keyboard, press the right or left arrow on its handle. The site shows each menu in exactly this order.",
      ),
      group("Footer menu", [menuList(store, "footer", sections)]),
      group("Footer", [footerTextRow(store), switchSetting(store, "showCredit", "Show “Built with Kaku”"), switchSetting(store, "showSocial", "Show my social links", socialHint(store))]),
    ],
    aside("Where menus appear", asideText),
  );
}
