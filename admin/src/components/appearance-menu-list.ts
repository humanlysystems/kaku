// One menu's items as the Menus mockup draws them: a handle to drag, Move up, Move down and Remove
// on each row, and Add menu item under the list. In the header menu a row dragged right goes under
// the item above it and a row dragged left comes back out; on the handle the arrow keys do the same.

import { h, s, uid } from "../dom";
import { isHeld } from "../holds";
import { icon } from "../icons";
import { openMenuPicker } from "./appearance-menu-picker";
import { type Direction, dropRow, indentRow, type MenuRow, moveRow, movingCount, outdentRow, removeRow, rowPosition } from "./appearance-menu-model";
import type { AppearanceStore, MenuLinkProblem, MenuLocation } from "./appearance-state";

/** How far a row must be dragged sideways to go under the item above it, or back out. */
const NEST_DRAG_PX = 28;
/** Movement below this is a click on the handle, not a drag. */
const DRAG_START_PX = 4;

const LOCATION_NAME: Record<MenuLocation, string> = { header: "header menu", footer: "footer menu" };

function gripIcon(): SVGElement {
  const dots = [3, 9].flatMap((cx) => [3, 8, 13].map((cy) => s("circle", { cx, cy, r: 1.5 })));
  return s("svg", { width: 12, height: 16, viewBox: "0 0 12 16", "aria-hidden": "true", fill: "currentColor" }, ...dots);
}

function chevron(direction: Direction): SVGElement {
  return s("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "aria-hidden": "true" }, s("path", { d: direction === "up" ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6" }));
}

const NOT_FOUND = "this link opens a “not found” page.";

/** What the line under a menu item says about a link that does not open its page (everyday mockup, 2). */
export function linkProblemText({ state, title, to }: MenuLinkProblem): string {
  const name = `“${title || "Untitled"}”`;
  switch (state) {
    case "moved":
      return `${name} moved to ${to}. Visitors are sent there from the old address.`;
    case "trash":
      return `${name} is in the trash, so ${NOT_FOUND}`;
    case "draft_again":
      return `${name} is a draft again, so ${NOT_FOUND}`;
    case "draft":
      return `${name} is a draft, so ${NOT_FOUND}`;
    case "scheduled":
      return `${name} is scheduled. Until it is published, ${NOT_FOUND}`;
    case "waiting":
      return `${name} takes this address when you publish its changes. Until then, ${NOT_FOUND}`;
    case "gone":
      return `Nothing is at this address any more, so ${NOT_FOUND}`;
  }
}

interface DragState {
  index: number;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  slot: number;
  depth: 0 | 1;
}

export function menuList(store: AppearanceStore, location: MenuLocation, sectionsForPicker: { name: string; path: string }[]): HTMLElement {
  const nests = location === "header";
  const list = h("ol", { class: "ap-menu", "aria-label": `${location === "header" ? "Header" : "Footer"} menu items, in order` });
  const status = h("p", { class: "vh", role: "status", "aria-live": "polite" });
  let drag: DragState | null = null;

  const rows = () => store.menus[location];

  /** Replaces the rows, redraws, and puts focus back on the moved row's control. */
  function commit(next: MenuRow[], focusKey?: string, focusControl = "grip"): void {
    store.menus[location] = next;
    store.changed();
    draw();
    if (!focusKey) return;
    const index = next.findIndex((row) => row.key === focusKey);
    // A move button that is now disabled (the row reached an end) cannot hold focus, so the handle takes it.
    const target = list.querySelector<HTMLElement>(`[data-key="${focusKey}"] [data-control="${focusControl}"]:not([disabled])`) ?? list.querySelector<HTMLElement>(`[data-key="${focusKey}"] [data-control="grip"]`);
    target?.focus();
    if (index >= 0) status.textContent = `${next[index]!.label}, ${rowPosition(next, index)}.`;
  }

  function step(index: number, change: (rows: MenuRow[], index: number) => MenuRow[] | null, control: string): void {
    const next = change(rows(), index);
    if (next) commit(next, rows()[index]!.key, control);
  }

  function onGripKey(event: KeyboardEvent, index: number): void {
    const actions: Record<string, () => void> = {
      ArrowUp: () => step(index, (all, at) => moveRow(all, at, "up"), "grip"),
      ArrowDown: () => step(index, (all, at) => moveRow(all, at, "down"), "grip"),
      ...(nests ? { ArrowRight: () => step(index, indentRow, "grip"), ArrowLeft: () => step(index, outdentRow, "grip") } : {}),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  /** The slot a drag points at: before the first other row whose middle is below the pointer. */
  function slotAt(clientY: number, index: number): number {
    const items = [...list.querySelectorAll<HTMLElement>("li[data-key]")];
    const count = movingCount(rows(), index);
    for (const [position, item] of items.entries()) {
      // The dragged row and the sub-items travelling with it are not drop targets.
      if (position >= index && position < index + count) continue;
      const box = item.getBoundingClientRect();
      if (clientY < box.top + box.height / 2) return position;
    }
    return items.length;
  }

  function showDropMarker(slot: number, depth: 0 | 1): void {
    for (const item of list.querySelectorAll(".ap-drop-before, .ap-drop-after")) item.classList.remove("ap-drop-before", "ap-drop-after", "ap-drop-child");
    const items = list.querySelectorAll<HTMLElement>("li[data-key]");
    const target = items[slot] ?? items[items.length - 1];
    if (!target) return;
    target.classList.add(items[slot] ? "ap-drop-before" : "ap-drop-after");
    if (depth === 1) target.classList.add("ap-drop-child");
  }

  function onPointerDown(event: PointerEvent, index: number): void {
    if (event.button !== 0) return;
    const grip = event.currentTarget as HTMLElement;
    grip.setPointerCapture(event.pointerId);
    drag = { index, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false, slot: index, depth: rows()[index]!.depth };
  }

  function onPointerMove(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_START_PX) return;
    drag.moved = true;
    const item = list.querySelectorAll<HTMLElement>("li[data-key]")[drag.index];
    item?.classList.add("ap-menu-dragging");
    // The lifted row follows the pointer; this is a live position, so it is set through CSSOM.
    if (item) item.style.transform = `translate(${Math.max(-NEST_DRAG_PX, Math.min(NEST_DRAG_PX, dx))}px, ${dy}px)`;
    const startDepth = rows()[drag.index]!.depth;
    drag.depth = nests && dx > NEST_DRAG_PX ? 1 : dx < -NEST_DRAG_PX ? 0 : startDepth;
    drag.slot = slotAt(event.clientY, drag.index);
    showDropMarker(drag.slot, drag.depth);
  }

  function onPointerEnd(event: PointerEvent, cancelled: boolean): void {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const finished = drag;
    drag = null;
    if (!finished.moved) return;
    if (cancelled) return draw();
    const key = rows()[finished.index]!.key;
    commit(dropRow(rows(), finished.index, finished.slot, finished.depth, nests), key);
  }

  /** Points the row at another address and keeps its place and sub-items. */
  function changeLink(key: string, change: Partial<Pick<MenuRow, "label" | "url">>): void {
    commit(rows().map((row) => (row.key === key ? { ...row, ...change } : row)), key);
  }

  /** The line and buttons under a link that does not open its page; nothing for one that does. */
  function linkProblem(row: MenuRow): (HTMLElement | null)[] {
    const problem = store.saved.menuLinks.find(({ url }) => url === row.url);
    if (!problem) return [];
    const { state, to } = problem;
    const moved = state === "moved" && to;
    const choose = async () => {
      const picked = await openMenuPicker(sectionsForPicker, () => !isHeld(addButton), row.label);
      if (picked) changeLink(row.key, picked);
      else fix.focus();
    };
    const fix = h("button", { type: "button", class: "set-row-btn", "aria-label": moved ? `Use ${to} for ${row.label}` : `Choose another page for ${row.label}`, onclick: () => (moved ? changeLink(row.key, { url: to }) : void choose()) }, moved ? `Use ${to}` : "Choose another page");
    return [h("span", { class: moved ? "ap-row-hint" : "ap-menu-problem" }, moved ? null : icon("warning", 14, 2), linkProblemText(problem)), h("span", { class: "ap-menu-fix" }, fix)];
  }

  function rowElement(row: MenuRow, index: number): HTMLElement {
    const all = rows();
    const position = rowPosition(all, index);
    const moveHint = nests ? "Drag up, down, left or right, or use the arrow keys" : "Drag, or use Move up and Move down";
    const grip = h("button", { type: "button", class: "ap-grip", "data-control": "grip", "aria-label": `Move ${row.label}, ${position}. ${moveHint}` }, gripIcon());
    grip.addEventListener("keydown", (event) => onGripKey(event, index));
    grip.addEventListener("pointerdown", (event) => onPointerDown(event, index));
    grip.addEventListener("pointermove", onPointerMove);
    grip.addEventListener("pointerup", (event) => onPointerEnd(event, false));
    grip.addEventListener("pointercancel", (event) => onPointerEnd(event, true));
    const moveButton = (direction: Direction) =>
      h("button", { type: "button", class: "ap-move", "data-control": direction, "aria-label": `Move ${row.label} ${direction}`, disabled: !moveRow(all, index, direction), onclick: () => step(index, (rowsNow, at) => moveRow(rowsNow, at, direction), direction) }, chevron(direction));
    const remove = h("button", { type: "button", class: "ap-move", "aria-label": `Remove ${row.label} from the ${LOCATION_NAME[location]}`, onclick: () => removeAt(index) }, icon("close", 14, 2));
    return h(
      "li",
      { class: ["ap-row", "ap-menu-row", row.depth === 1 && "ap-menu-child"], "data-key": row.key },
      h("span", { class: "ap-menu-item" }, grip, h("span", { class: "ap-row-text" }, row.label, h("span", { class: "ap-row-hint" }, `${row.url} · ${position}`), linkProblem(row))),
      h("span", { class: "ap-menu-actions" }, moveButton("up"), moveButton("down"), remove),
    );
  }

  function removeAt(index: number): void {
    const removed = rows()[index]!;
    const next = removeRow(rows(), index);
    const neighbour = next[Math.min(index, next.length - 1)];
    commit(next, neighbour?.key);
    status.textContent = `${removed.label} removed from the ${LOCATION_NAME[location]}.`;
    if (!neighbour) addButton.focus();
  }

  const addButton = h("button", {
    type: "button",
    class: "ap-add",
    onclick: async () => {
      // A save started meanwhile draws the tab again, which would take the dialog and what was typed in it away.
      const picked = await openMenuPicker(sectionsForPicker, () => !isHeld(addButton));
      if (!picked) return addButton.focus();
      const row: MenuRow = { key: uid("menu"), label: picked.label, url: picked.url, depth: 0 };
      commit([...rows(), row], row.key);
    },
  }, "+ Add menu item");

  function draw(): void {
    const all = rows();
    list.replaceChildren(...(all.length ? all.map(rowElement) : [h("li", { class: ["ap-row", "ap-menu-empty"] }, h("span", { class: "ap-row-hint" }, `The ${LOCATION_NAME[location]} has no items.`))]));
  }

  draw();
  return h("div", {}, list, h("div", { class: "ap-row" }, addButton), status);
}
