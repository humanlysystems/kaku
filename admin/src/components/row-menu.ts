// The "…" button of a row in a list and the menu it opens (gallery-trash-publish mockup): Edit, View on site,
// Move to trash, and Unpublish for a project. The arrow keys move through it, and Escape or a click elsewhere closes it, as for any popover.

import { h, s } from "../dom";

export interface MenuItem {
  label: string;
  /** A link when set; `newTab` for one that leaves the admin. */
  href?: string;
  newTab?: boolean;
  danger?: boolean;
  onPick?: (event: MouseEvent) => void;
}

/** Room kept under the menu, for the phone's bottom bar. */
const ROOM_BELOW = 80;
const GAP = 4;

const dotsIcon = () => s("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": "true" }, ...[5, 12, 19].map((cx) => s("circle", { cx, cy: 12, r: 1.8 })));

function menuItem(item: MenuItem, close: () => void): HTMLElement {
  const attributes = { role: "menuitem", tabindex: "-1", class: ["row-menu-item", item.danger && "row-menu-danger"], onclick: (event: MouseEvent) => (close(), item.onPick?.(event)) };
  return item.href ? h("a", { ...attributes, href: item.href, ...(item.newTab ? { target: "_blank", rel: "noopener" } : {}) }, item.label) : h("button", { ...attributes, type: "button" }, item.label);
}

function onMenuKeys(menu: HTMLElement, event: KeyboardEvent): void {
  const items = [...menu.querySelectorAll<HTMLElement>(".row-menu-item")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[event.key];
  // Tab leaves the menu, which then has no reason to stay open.
  if (event.key === "Tab") menu.hidePopover();
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
}

/** Each opening draws a new menu, so a long list does not carry one for every row. */
export function rowMenu(name: string, items: () => MenuItem[]): HTMLButtonElement {
  const button = h("button", { type: "button", class: "row-dots", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": `Actions for ${name}` }, dotsIcon());
  const isOpen = () => button.getAttribute("aria-expanded") === "true";
  // The browser closes an open menu when this button is pressed, before the click arrives, and the click would then
  // open another one. A press therefore notes that it closed a menu. A click from the keyboard has no press (detail 0).
  let pressClosedMenu = false;
  button.addEventListener("pointerdown", () => (pressClosedMenu = isOpen()));
  button.addEventListener("click", (click) => {
    if (isOpen() || (pressClosedMenu && click.detail > 0)) return void button.parentElement?.querySelector<HTMLElement>(".row-menu")?.hidePopover();
    const menu: HTMLElement = h("div", { class: "row-menu", popover: "auto", role: "menu", "aria-label": `Actions for ${name}`, onkeydown: (event: KeyboardEvent) => onMenuKeys(menu, event) });
    const close = () => menu.hidePopover();
    menu.append(...items().map((item) => menuItem(item, close)));
    // The menu keeps its place on the screen, so a page that scrolls would leave it behind.
    window.addEventListener("scroll", close, { capture: true });
    menu.addEventListener("toggle", (event) => {
      if ((event as ToggleEvent).newState !== "closed") return;
      window.removeEventListener("scroll", close, { capture: true });
      button.setAttribute("aria-expanded", "false");
      menu.remove();
    });
    // Beside the button, so the menu goes when its row does. Safari does not focus a button that is clicked, and
    // closing the menu gives focus back to what had it.
    button.focus();
    button.after(menu);
    menu.showPopover();
    const at = button.getBoundingClientRect();
    menu.style.top = `${Math.max(GAP, Math.min(at.bottom + GAP, window.innerHeight - menu.offsetHeight - ROOM_BELOW))}px`;
    menu.style.left = `${Math.max(GAP, at.right - menu.offsetWidth)}px`;
    button.setAttribute("aria-expanded", "true");
    menu.querySelector<HTMLElement>(".row-menu-item")?.focus();
  });
  return button;
}
