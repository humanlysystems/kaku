// The rail's + button (Dashboard mockup): a menu of what can be started from anywhere in the admin.
// It opens on click or hover, from the button; inside it the arrow keys move, each item's letter
// picks it, and Escape closes it and returns focus to the button.
//
// While the menu is open the rail is held open by a class rather than by :hover, and leaving the
// rail closes both only after a short grace, so a pointer on its way to an item never drops them.

import { h } from "../dom";
import { icon, type IconName } from "../icons";
import { href, navigate } from "../router";
import { can, session } from "../session";

interface QuickItem {
  label: string;
  description: string;
  to: string;
  icon: IconName;
  /** The letter that picks the item while the menu is open. */
  key: string;
  visible: () => boolean;
  /** New entries are refused while the site is restored, so these items pause. */
  newEntry: boolean;
}

const QUICK_ITEMS: QuickItem[] = [
  { label: "Post", description: "Write something new", to: "/posts/new", icon: "posts", key: "P", visible: () => true, newEntry: true },
  { label: "Project", description: "Show your work or an app", to: "/projects/new", icon: "projects", key: "J", visible: () => can("pagesProjects"), newEntry: true },
  { label: "Note", description: "A quick thought", to: "/notes", icon: "notes", key: "N", visible: () => true, newEntry: true },
  { label: "Page", description: "About, contact and others", to: "/pages/new", icon: "pages", key: "G", visible: () => can("pagesProjects"), newEntry: true },
  { label: "Upload media", description: "Images and PDFs", to: "/media", icon: "upload", key: "U", visible: () => true, newEntry: false },
];

/** How long the pointer may be away from the rail and menu before they close, as with a desktop menu. */
const LEAVE_GRACE_MS = 400;

/** Returns the button for the rail's panel and the menu, which sits outside the panel's clipping. */
export function quickAdd(rail: HTMLElement): { button: HTMLButtonElement; menu: HTMLElement } {
  const paused = Boolean(session.maintenance?.on);
  const items = QUICK_ITEMS.filter((item) => item.visible());
  const links = items.map((item) => {
    const off = paused && item.newEntry;
    return h(
      "a",
      { role: "menuitem", class: "quick-item", href: href(item.to), tabindex: "-1", "aria-disabled": off ? "true" : undefined, title: off ? "Paused during maintenance" : undefined, "aria-keyshortcuts": item.key, dataset: { key: item.key, to: item.to } },
      h("span", { class: "quick-icon" }, icon(item.icon, 16)),
      h("span", { class: "quick-text" }, h("b", {}, item.label), h("small", {}, off ? "Paused during maintenance" : item.description)),
      h("kbd", { "aria-hidden": "true" }, item.key),
    ) as HTMLAnchorElement;
  });
  const menu = h("div", { class: "quick-menu", role: "menu", "aria-label": "Add new", hidden: true }, links.slice(0, -1), h("hr", { class: "quick-rule" }), links.slice(-1));
  const button = h(
    "button",
    { type: "button", class: ["rail-item", "rail-quick"], "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Add new" },
    h("span", { class: "rail-quick-mark" }, icon("plus", 18, 2.6)),
    h("span", { class: "rail-label" }, h("span", {}, "Add new"), h("span", { class: "rail-desc" }, "A post, note, page or media")),
  ) as HTMLButtonElement;

  const isOpen = () => !menu.hidden;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  // The shell puts the menu inside the rail; presses and focus in either count as inside the control.
  const inside = (node: EventTarget | null) => rail.contains(node as Node | null) || menu.contains(node as Node | null);
  // A press outside the rail and menu closes the menu at once; the grace is only for a passing pointer.
  const pressOutside = (event: Event) => {
    if (!inside(event.target)) setOpen(false);
  };
  const cancelLeave = () => clearTimeout(leaveTimer);
  function setOpen(open: boolean, focusFirst = false): void {
    cancelLeave();
    menu.hidden = !open;
    rail.classList.toggle("rail-held", open);
    // Listens on the document only while open, so a rail rebuilt on every screen leaves nothing behind.
    if (open) document.addEventListener("pointerdown", pressOutside);
    else document.removeEventListener("pointerdown", pressOutside);
    button.setAttribute("aria-expanded", String(open));
    if (open && focusFirst) links.find((link) => !link.hasAttribute("aria-disabled"))?.focus();
  }
  function pick(link: HTMLAnchorElement, event?: Event): void {
    event?.preventDefault();
    if (link.hasAttribute("aria-disabled")) return;
    setOpen(false);
    void navigate(link.dataset.to!);
  }

  // Hover opens the menu on the way to the button, so the click that follows keeps it open rather
  // than closing it again; a second click closes it.
  let openedByHover = false;
  button.addEventListener("click", () => {
    setOpen(openedByHover || !isOpen(), true);
    openedByHover = false;
  });
  button.addEventListener("mouseenter", () => {
    if (isOpen()) return;
    openedByHover = true;
    setOpen(true);
  });
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true, true);
    }
  });
  rail.addEventListener("mouseleave", () => {
    openedByHover = false;
    if (isOpen() && !menu.contains(document.activeElement)) leaveTimer = setTimeout(() => setOpen(false), LEAVE_GRACE_MS);
  });
  rail.addEventListener("mouseenter", cancelLeave);

  rail.addEventListener("focusout", (event) => {
    if (!inside(event.relatedTarget)) setOpen(false);
  });
  for (const link of links) link.addEventListener("click", (event) => pick(link, event));
  menu.addEventListener("keydown", (event) => {
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      button.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      links[(index + (event.key === "ArrowDown" ? 1 : -1) + links.length) % links.length]!.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      links[event.key === "Home" ? 0 : links.length - 1]!.focus();
    } else {
      const match = links.find((link) => link.dataset.key === event.key.toUpperCase());
      if (match && !event.metaKey && !event.ctrlKey && !event.altKey) pick(match, event);
    }
  });
  return { button, menu };
}
