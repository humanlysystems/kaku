// The editor's own top bar (Editor mockup): the site mark back to the list, where the entry lives,
// the save state, Publish, More options and the person's avatar.

import { type Child, h, replace, uid } from "../dom";
import { href } from "../router";
import { session } from "../session";
import type { SaveState } from "./editor-autosave";
import { moreDots } from "./editor-icons";
import { avatar, siteMark } from "./ui";

export interface MenuEntry {
  label: string;
  /** Shown at the right of the item, such as the number of revisions. */
  detail?: string;
  danger?: boolean;
  /** A rule above this item. */
  separated?: boolean;
  run: () => void;
}

export interface BarOptions {
  listPath: string;
  listName: string;
  onBack: (event: MouseEvent) => void;
  onPublish: () => void;
  menuEntries: () => MenuEntry[];
}

export interface Bar {
  element: HTMLElement;
  setPlace: (content: Child[]) => void;
  setSave: (state: SaveState, savedLabel: string) => void;
  setPublish: (label: string | null, disabled?: boolean) => void;
  /** Closes the More options menu; true when it was open. */
  closeMenu: () => boolean;
}

const SAVE_LABELS: Record<Exclude<SaveState, "saved">, string> = { pending: "Saving…", saving: "Saving…", failed: "Not saved", conflict: "Not saved" };

function moreMenu(entries: () => MenuEntry[]): { element: HTMLElement; close: () => boolean } {
  const menuId = uid("more");
  const menu = h("div", { class: ["ed-menu", "ed-more-menu"], id: menuId, role: "menu", "aria-label": "More options", hidden: true });
  const toggle = h("button", { type: "button", class: "ed-more", "aria-label": "More options", "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": menuId, onclick: () => (menu.hidden ? open() : close()) }, moreDots());
  const items = () => Array.from(menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]"));
  function open(): void {
    replace(
      menu,
      entries().map((entry) => [
        entry.separated ? h("hr", { role: "separator" }) : null,
        h("button", { type: "button", role: "menuitem", class: entry.danger ? "ed-danger-text" : undefined, onclick: () => (close(), entry.run()) }, h("span", {}, entry.label), entry.detail ? h("span", { class: "ed-menu-detail" }, entry.detail) : null),
      ]),
    );
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    items()[0]?.focus();
    setTimeout(() => document.addEventListener("click", outside));
  }
  function close(): boolean {
    if (menu.hidden) return false;
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside);
    if (menu.contains(document.activeElement)) toggle.focus();
    return true;
  }
  const outside = (event: MouseEvent) => {
    if (!menu.contains(event.target as Node) && event.target !== toggle) close();
  };
  menu.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(index + step + list.length) % list.length]?.focus();
    } else if (event.key === "Tab") close();
  });
  return { element: h("div", { class: "ed-more-wrap" }, toggle, menu), close };
}

export function editorBar(options: BarOptions): Bar {
  const config = session.config;
  const title = config?.siteTitle ?? "Site";
  const place = h("span", { class: "ed-place" });
  const dot = h("span", { class: "ed-save-dot", "aria-hidden": "true" });
  const saveText = h("span", {});
  const save = h("span", { class: "ed-save", role: "status" }, dot, saveText);
  const publish = h("button", { type: "button", class: ["btn", "ed-publish"], onclick: options.onPublish });
  const more = moreMenu(options.menuEntries);
  const me = session.me;
  const element = h(
    "header",
    { class: "ed-bar" },
    h(
      "div",
      { class: "ed-bar-side" },
      h("a", { class: "ed-back", href: href(options.listPath), "aria-label": `${title}, back to ${options.listName}`, onclick: options.onBack }, siteMark(title, config?.iconUrl ?? null)),
      place,
      save,
    ),
    h("div", { class: ["ed-bar-side", "ed-bar-end"] }, publish, more.element, me ? avatar(me.name || me.email) : null),
  );
  return {
    element,
    setPlace: (content) => replace(place, content),
    setSave: (state, savedLabel) => {
      saveText.textContent = state === "saved" ? savedLabel : SAVE_LABELS[state];
      dot.hidden = state === "failed" || state === "conflict";
      dot.classList.toggle("ed-save-dot-saved", state === "saved");
      save.classList.toggle("ed-save-bad", state === "failed" || state === "conflict");
    },
    setPublish: (label, disabled = false) => {
      publish.hidden = label === null;
      publish.textContent = label ?? "";
      publish.disabled = disabled;
    },
    closeMenu: more.close,
  };
}
