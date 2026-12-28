// The menus that open beside the rail (Rail mockup): +, Content, Site and the account. One is open at
// a time. The pointer opens a menu by resting on its button and closes it by leaving, after a short
// grace so the way across the gap never drops it. A click keeps the menu open until the next click,
// Escape or a press elsewhere. Touch and the keyboard open menus by pressing the button. On a phone
// (RailPhone mockup) the rail is two bars, one at the top and one at the bottom, and only a press opens
// a menu: under the top bar or above the bottom one, centred on its button.

import { h } from "../dom";
import { icon, type IconName } from "../icons";
import { href, navigate } from "../router";

const OPEN_DELAY_MS = 120;
/** Longer once a menu is open, so crossing another button on the way to it does not switch menus. */
const SWITCH_DELAY_MS = 220;
const LEAVE_GRACE_MS = 350;
/** Space kept between a menu and the top or bottom of the window. */
const WINDOW_MARGIN = 12;
/** The same on a phone, between a menu and the sides of the screen. */
const PHONE_MARGIN = 10;
/** Where rail.css turns the rail into two bars. */
const PHONE = "(max-width: 720px)";
/** Where the arrow keys move a caret or change a value. */
const TYPING = "input, textarea, select, [contenteditable], [role='slider'], dialog";

export interface RailRow {
  label: string;
  description?: string;
  icon: IconName;
  /** An admin address. A row without one runs onPick. */
  to?: string;
  onPick?: () => void;
  count?: number;
  current?: boolean;
  /** The letter that picks the row while its menu has the focus. */
  key?: string;
  /** Shown and announced, but refused. */
  off?: boolean;
  title?: string;
}

export interface RailMenu {
  name: string;
  button: HTMLButtonElement;
  menu: HTMLElement;
}

/** What is open, so a rail that is drawn again can open the same menu. */
export interface OpenRailMenu {
  name: string;
  byHover: boolean;
  /** The pointer has left, and the menu closes after the grace. */
  leaving?: boolean;
}

export const phoneLayout = (): MediaQueryList => window.matchMedia(PHONE);
export const isOnPhone = (): boolean => phoneLayout().matches;

function railRow(row: RailRow): HTMLElement {
  const content = [
    icon(row.icon, 19),
    h("span", { class: "rail-row-text" }, row.label, row.description ? h("small", {}, row.description) : null),
    !row.count ? null : h("span", { class: "rail-row-count" }, String(row.count)),
    row.key ? h("kbd", { "aria-hidden": "true" }, row.key) : null,
  ];
  const shared = { role: "menuitem", class: "rail-row", tabindex: "-1", title: row.title, "aria-disabled": row.off ? "true" : undefined, "aria-keyshortcuts": row.key };
  if (row.to === undefined) return h("button", { type: "button", ...shared, onclick: () => row.onPick?.() }, ...content);
  return h("a", { ...shared, href: href(row.to), "aria-current": row.current ? "page" : undefined, dataset: { to: row.to, ...(row.key ? { key: row.key } : {}) } }, ...content);
}

/** A closed menu; each group of rows is set apart by a line. */
export function railMenu(name: string, label: string, button: HTMLButtonElement, groups: RailRow[][]): RailMenu {
  const rows = groups.filter((group) => group.length).flatMap((group, index) => [...(index ? [h("hr", {})] : []), ...group.map(railRow)]);
  // The bottom bar of a phone holds the items with a label, so their menus rise.
  const rises = button.classList.contains("rail-go");
  return { name, button, menu: h("div", { class: ["rail-menu", rises && "rail-menu-rises"], role: "menu", "aria-label": label, hidden: true }, ...rows) };
}

export function railMenus(rail: HTMLElement, menus: RailMenu[]) {
  let open: RailMenu | null = null;
  let byHover = false;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;

  const rowsOf = (menu: RailMenu): HTMLElement[] => [...menu.menu.querySelectorAll<HTMLElement>(".rail-row")];
  const isOff = (row: HTMLElement): boolean => row.getAttribute("aria-disabled") === "true";
  const focusFirst = (menu: RailMenu) => rowsOf(menu).find((row) => !isOff(row))?.focus();

  const pressOutside = (event: Event) => {
    const target = event.target as Element | null;
    // A phone's bars have room between their buttons, which counts as outside too. So does the site link there:
    // it opens another tab, and nothing else would close the menu.
    if (!rail.contains(target) || (isOnPhone() && (target?.closest(".rail-site") || !target?.closest("a, button, .rail-menu")))) show(null);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === "Escape") escape();
    // A control elsewhere on the page that has used the key keeps it.
    else if (!event.defaultPrevented) chooseByKey(event);
  };
  const escape = () => {
    if (!open) return;
    const { button } = open;
    // A menu opened by a passing pointer leaves the focus where the person is working.
    const focusInside = rail.contains(document.activeElement);
    show(null);
    if (focusInside) button.focus();
  };

  /** Level with its button, and moved up or down as needed to stay inside the window. On a phone, sideways instead. */
  function place({ button, menu }: RailMenu): void {
    const box = button.getBoundingClientRect();
    // The body's own padding is the room a camera cutout or the home indicator takes (base.css).
    const room = getComputedStyle(document.body);
    if (isOnPhone()) {
      const middle = box.left + box.width / 2;
      const least = PHONE_MARGIN + (parseFloat(room.paddingLeft) || 0);
      const most = document.documentElement.clientWidth - menu.offsetWidth - PHONE_MARGIN - (parseFloat(room.paddingRight) || 0);
      const left = Math.max(least, Math.min(middle - menu.offsetWidth / 2, most));
      menu.style.left = `${left}px`;
      menu.style.setProperty("--from", `${middle - left}px`);
      return;
    }
    const lowest = document.documentElement.clientHeight - menu.offsetHeight - WINDOW_MARGIN - (parseFloat(room.paddingBottom) || 0);
    const top = Math.max(WINDOW_MARGIN + (parseFloat(room.paddingTop) || 0), Math.min(box.top - 4, lowest));
    menu.style.top = `${top}px`;
    // The menu grows out of the middle of its button.
    menu.style.setProperty("--from", `${box.top + box.height / 2 - top}px`);
  }

  const placeOpen = () => open && place(open);

  function show(next: RailMenu | null, hover = false): void {
    clearTimeout(openTimer);
    stay();
    open = next;
    byHover = hover;
    for (const one of menus) {
      const shown = one === next;
      one.menu.hidden = !shown;
      one.button.setAttribute("aria-expanded", String(shown));
      if (shown && !hover) one.button.dataset.kept = "";
      else delete one.button.dataset.kept;
    }
    // Listens on the document only while a menu is open, so a rail rebuilt on every screen leaves nothing behind.
    document.removeEventListener("pointerdown", pressOutside);
    document.removeEventListener("keydown", keys);
    window.removeEventListener("resize", placeOpen);
    if (!next) return;
    document.addEventListener("pointerdown", pressOutside);
    document.addEventListener("keydown", keys);
    window.addEventListener("resize", placeOpen);
    place(next);
  }

  function stay(): void {
    clearTimeout(leaveTimer);
    leaveTimer = undefined;
  }

  function closeSoon(): void {
    stay();
    if (byHover) leaveTimer = setTimeout(() => show(null), LEAVE_GRACE_MS);
  }

  function leaveSoon(event: PointerEvent): void {
    if (event.pointerType !== "mouse") return;
    clearTimeout(openTimer);
    closeSoon();
  }

  for (const one of menus) {
    one.button.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "mouse" || isOnPhone()) return;
      clearTimeout(openTimer);
      if (open === one) return stay();
      if (open && !byHover) return;
      openTimer = setTimeout(() => show(one, true), open ? SWITCH_DELAY_MS : OPEN_DELAY_MS);
    });
    one.button.addEventListener("pointerleave", leaveSoon);
    one.button.addEventListener("click", (event) => {
      // The first click on a menu the pointer opened keeps it open rather than closing it.
      if (open === one && !byHover) return show(null);
      show(one);
      // Safari leaves a clicked button without focus, and the arrow and letter keys need it. A click
      // without a pointer comes from the keyboard, which goes straight to the first row.
      if (event.detail) one.button.focus({ preventScroll: true });
      else focusFirst(one);
    });
    // The arrow that opens a menu button's menu. Once open, the keys are read on the document.
    one.button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" || open === one || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      show(one);
      focusFirst(one);
    });
    one.menu.addEventListener("pointerenter", () => {
      clearTimeout(openTimer);
      stay();
    });
    one.menu.addEventListener("pointerleave", leaveSoon);
    // Someone who goes into the menu with the keyboard keeps it, wherever the pointer goes.
    one.menu.addEventListener("focusin", () => {
      if (open === one && byHover) show(one);
    });
    for (const row of rowsOf(one))
      row.addEventListener("click", (event) => {
        if (isOff(row)) event.preventDefault();
        else show(null);
      });
  }

  // The rail scrolls in a short window, and its buttons with it. A scroll does not bubble, so it is caught on the way down.
  rail.addEventListener("scroll", placeOpen, { capture: true, passive: true });
  rail.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !rail.contains(event.relatedTarget as Node)) show(null);
  });

  /**
   * The arrows also reach a menu the pointer opened, which leaves the focus on the page, unless someone is
   * typing there. The other keys work only from the rail, so a letter pressed on the page starts nothing.
   */
  function chooseByKey(event: KeyboardEvent): void {
    if (!open || event.metaKey || event.ctrlKey || event.altKey) return;
    const isArrow = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (!rail.contains(document.activeElement) && !(isArrow && !document.activeElement?.closest(TYPING))) return;
    const rows = rowsOf(open);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const steps: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at < 0 ? rows.length - 1 : at - 1, Home: 0, End: rows.length - 1 };
    const step = steps[event.key];
    if (step !== undefined) {
      event.preventDefault();
      rows[(step + rows.length) % rows.length]!.focus();
      return;
    }
    const picked = rows.find((row) => row.dataset.key === event.key.toUpperCase());
    if (!picked || isOff(picked)) return;
    event.preventDefault();
    show(null);
    void navigate(picked.dataset.to!);
  }

  return {
    /**
     * Has an item without a menu restart the close timer as the pointer leaves it, as the menu buttons do. The
     * open menu would otherwise close, and cancel the switch, while the pointer rests on the next button.
     */
    passOver(item: HTMLElement): HTMLElement {
      item.addEventListener("pointerleave", leaveSoon);
      return item;
    },
    current: (): OpenRailMenu | null => (open ? { name: open.name, byHover, leaving: leaveTimer !== undefined } : null),
    show(which: OpenRailMenu | null): void {
      // The window may have become a phone's meanwhile, where every open menu is one that was tapped.
      show(menus.find((one) => one.name === which?.name) ?? null, which?.byHover && !isOnPhone());
      if (which?.leaving) closeSoon();
    },
    /** Closes a menu the pointer opened; one kept open by a click stays. */
    closeHovered(): void {
      if (byHover) show(null);
    },
  };
}
