// A list whose rows are put in order by dragging a handle (SettingsReading mockup). The row follows
// the pointer from where it was grabbed and the other rows slide aside; from the keyboard, Space on
// the handle picks the row up, the arrow keys move it, Space or Enter drops it and Escape puts it
// back. Each move is read out by a live region. Used by the home page's blocks.

import { h } from "../dom";
import { icon } from "../icons";

export interface SortableOptions {
  /** The list's name for assistive technology, such as "Home page blocks". */
  label: string;
  /** Called once a row settles somewhere new, with its old and new positions. */
  onMove: (from: number, to: number) => void;
}

export interface SortableList {
  element: HTMLElement;
  /**
   * Puts the rows in the list; each row's handle comes from sortHandle. A row still held from the
   * keyboard settles first, so `build` reads the order the person left it in.
   */
  draw: (build: () => HTMLElement[]) => void;
  /** Drops a row still held from the keyboard where it now is; a save calls it before reading the order. */
  settle: () => void;
}

/** The drag handle for a row; `name` is what the row is called, such as "Latest from Blog". */
export function sortHandle(name: string): HTMLButtonElement {
  return h("button", { type: "button", class: "sort-handle", "aria-label": `Move ${name}. Space picks it up, the arrow keys move it, Space drops it.`, dataset: { name } }, icon("grip", 16)) as HTMLButtonElement;
}

export function sortableList(options: SortableOptions): SortableList {
  const list = h("ol", { class: "sort-list", "aria-label": options.label }) as HTMLElement;
  const live = h("p", { class: "vh", role: "status", "aria-live": "assertive" });
  const element = h("div", { class: "sort" }, list, live) as HTMLElement;
  const rows = () => [...list.children] as HTMLElement[];
  const nameOf = (row: HTMLElement) => (row.querySelector(".sort-handle") as HTMLElement | null)?.dataset.name ?? "Block";
  const say = (text: string) => void (live.textContent = text);

  /**
   * Changes the order, then slides each row from where it was to where it is now (FLIP), so the
   * other rows move aside rather than jump. `held` is the row under the pointer, which is not slid.
   */
  function slide(change: () => void, held?: HTMLElement): void {
    const before = new Map(rows().map((row) => [row, row.getBoundingClientRect().top]));
    change();
    for (const row of rows()) {
      const delta = (before.get(row) ?? 0) - row.getBoundingClientRect().top;
      if (row === held || !delta) continue;
      row.classList.add("sort-instant");
      row.style.transform = `translateY(${delta}px)`;
      requestAnimationFrame(() => {
        row.classList.remove("sort-instant");
        row.style.transform = "";
      });
    }
  }

  function settle(row: HTMLElement, from: number): void {
    const to = rows().indexOf(row);
    if (to !== from) options.onMove(from, to);
  }

  /** Pointer drag. Layout positions (offsetTop) ignore transforms, so sliding rows never skew it. */
  function startDrag(row: HTMLElement, event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    // A drag first settles a row still held from the keyboard.
    dropPicked();
    const from = rows().indexOf(row);
    const grabOffset = event.clientY - row.getBoundingClientRect().top;
    const listTop = () => list.getBoundingClientRect().top;
    row.classList.add("sort-lifted");
    document.body.classList.add("sort-dragging");
    const move = (moved: PointerEvent) => {
      const target = rows().find((other) => other !== row && moved.clientY < listTop() + other.offsetTop + other.offsetHeight / 2) ?? null;
      if (row.nextElementSibling !== target) slide(() => list.insertBefore(row, target), row);
      row.style.transform = `translateY(${moved.clientY - grabOffset - (listTop() + row.offsetTop)}px) scale(1.02)`;
    };
    // Window listeners keep the drag going when the pointer leaves the handle or the list.
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.classList.remove("sort-dragging");
      row.classList.remove("sort-lifted");
      row.style.transform = "";
      say(`${nameOf(row)}, block ${rows().indexOf(row) + 1} of ${rows().length}.`);
      settle(row, from);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  let picked: { row: HTMLElement; from: number } | null = null;

  /** Drops a row picked up from the keyboard where it now is, so its move is never lost. */
  function dropPicked(): void {
    if (!picked) return;
    const { row, from } = picked;
    picked = null;
    row.classList.remove("sort-picked");
    settle(row, from);
  }

  function onKey(row: HTMLElement, handle: HTMLElement, event: KeyboardEvent): void {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (picked?.row === row) {
        dropPicked();
        say(`${nameOf(row)} dropped at block ${rows().indexOf(row) + 1} of ${rows().length}.`);
      } else {
        dropPicked();
        picked = { row, from: rows().indexOf(row) };
        row.classList.add("sort-picked");
        say(`${nameOf(row)} picked up. Use the arrow keys, then Space to drop.`);
      }
      return;
    }
    if (picked?.row !== row) return;
    const index = rows().indexOf(row);
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const to = event.key === "ArrowUp" ? index - 1 : index + 1;
      if (to < 0 || to >= rows().length) return;
      slide(() => list.insertBefore(row, rows()[event.key === "ArrowUp" ? to : to + 1] ?? null));
      handle.focus();
      say(`Block ${to + 1} of ${rows().length}.`);
    } else if (event.key === "Escape") {
      event.preventDefault();
      const { from } = picked;
      picked = null;
      row.classList.remove("sort-picked");
      slide(() => list.insertBefore(row, rows().filter((other) => other !== row)[from] ?? null));
      handle.focus();
      say("Move cancelled.");
    }
  }

  function draw(build: () => HTMLElement[]): void {
    dropPicked();
    const next = build();
    list.replaceChildren(...next);
    for (const row of next) {
      const handle = row.querySelector(".sort-handle") as HTMLElement | null;
      if (!handle) continue;
      handle.addEventListener("pointerdown", (event) => startDrag(row, event as PointerEvent));
      handle.addEventListener("keydown", (event) => onKey(row, handle, event as KeyboardEvent));
    }
  }

  return { element, draw, settle: dropPicked };
}
