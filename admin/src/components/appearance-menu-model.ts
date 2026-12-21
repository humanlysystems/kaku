// Menus as the Menus tab edits them: a flat list of rows, each at depth 0 (a top item) or depth 1
// (under the nearest top item above it). A flat list keeps drag and the arrow keys simple; the tree
// the server stores is rebuilt from it on save. Menus nest one level, and only the header menu nests.

import { uid } from "../dom";

export interface MenuItem {
  label: string;
  url: string;
  children: MenuItem[];
}

export interface MenuRow {
  /** Stable across moves, so focus can follow a row after the list is redrawn. */
  key: string;
  label: string;
  url: string;
  depth: 0 | 1;
}

export const rowsFromItems = (items: MenuItem[]): MenuRow[] =>
  items.flatMap((item) => [{ key: uid("menu"), label: item.label, url: item.url, depth: 0 as const }, ...item.children.map((child) => ({ key: uid("menu"), label: child.label, url: child.url, depth: 1 as const }))]);

export function itemsFromRows(rows: MenuRow[]): MenuItem[] {
  const items: MenuItem[] = [];
  for (const row of rows) {
    const parent = items.at(-1);
    if (row.depth === 1 && parent) parent.children.push({ label: row.label, url: row.url, children: [] });
    else items.push({ label: row.label, url: row.url, children: [] });
  }
  return items;
}

/** The index just past a top item's children. */
const blockEnd = (rows: MenuRow[], start: number): number => {
  let end = start + 1;
  while (end < rows.length && rows[end]!.depth === 1) end += 1;
  return end;
};

/** The start of the top-level block that holds index. */
const blockStart = (rows: MenuRow[], index: number): number => {
  let start = index;
  while (start > 0 && rows[start]!.depth === 1) start -= 1;
  return start;
};

const moveRange = (rows: MenuRow[], from: number, count: number, to: number): MenuRow[] => {
  const next = [...rows];
  const moved = next.splice(from, count);
  next.splice(to > from ? to - count : to, 0, ...moved);
  return next;
};

/** How many rows move together when a row is dragged: a top item carries its sub-items. */
export const movingCount = (rows: MenuRow[], index: number): number => (rows[index]?.depth === 0 ? blockEnd(rows, index) - index : 1);

export type Direction = "up" | "down";

/**
 * Moves a row one step. A top item moves with its children past the neighbouring top item. A
 * sub-item moves among its siblings and, at either end, into the neighbouring top item, so it stays
 * a sub-item until it is moved left. Returns null when the row cannot move that way.
 */
export function moveRow(rows: MenuRow[], index: number, direction: Direction): MenuRow[] | null {
  const row = rows[index];
  if (!row) return null;
  if (row.depth === 0) {
    const end = blockEnd(rows, index);
    if (direction === "up") return index === 0 ? null : moveRange(rows, index, end - index, blockStart(rows, index - 1));
    return end >= rows.length ? null : moveRange(rows, index, end - index, blockEnd(rows, end));
  }
  if (direction === "up") {
    const above = rows[index - 1]!;
    if (above.depth === 1) return moveRange(rows, index, 1, index - 1);
    // The row is the first sub-item: it joins the end of the previous top item's children.
    return index - 1 === 0 ? null : moveRange(rows, index, 1, index - 1);
  }
  const below = rows[index + 1];
  if (!below) return null;
  if (below.depth === 1) return moveRange(rows, index, 1, index + 2);
  // The row is the last sub-item: it becomes the first sub-item of the next top item.
  return moveRange(rows, index, 1, index + 2);
}

export const canMove = (rows: MenuRow[], index: number, direction: Direction): boolean => moveRow(rows, index, direction) !== null;

/** A top item without sub-items goes under the top item above it. */
export function indentRow(rows: MenuRow[], index: number): MenuRow[] | null {
  const row = rows[index];
  if (!row || row.depth === 1 || index === 0 || blockEnd(rows, index) !== index + 1) return null;
  return rows.map((item, position) => (position === index ? { ...item, depth: 1 } : item));
}

/** A sub-item comes out to the top level, just after the item it was under and that item's other sub-items. */
export function outdentRow(rows: MenuRow[], index: number): MenuRow[] | null {
  const row = rows[index];
  if (!row || row.depth === 0) return null;
  const end = blockEnd(rows, blockStart(rows, index));
  const moved = moveRange(rows, index, 1, end);
  return moved.map((item) => (item.key === row.key ? { ...item, depth: 0 } : item));
}

/**
 * Moves a row (with its children, for a top item) to a drop slot from a drag, at the depth the drag
 * asked for. A top item never lands between another item and its children, and the first row is
 * always a top item.
 */
export function dropRow(rows: MenuRow[], index: number, slot: number, depth: 0 | 1, nests: boolean): MenuRow[] {
  const count = movingCount(rows, index);
  if (slot >= index && slot <= index + count) {
    // Dropped on itself: only the depth can change.
    return (depth === 1 && nests ? indentRow(rows, index) : depth === 0 ? outdentRow(rows, index) : null) ?? rows;
  }
  const withoutRow = [...rows.slice(0, index), ...rows.slice(index + count)];
  let target = slot > index ? slot - count : slot;
  const carriesChildren = count > 1;
  const finalDepth: 0 | 1 = nests && depth === 1 && !carriesChildren && target > 0 ? 1 : 0;
  if (finalDepth === 0 && target < withoutRow.length && withoutRow[target]!.depth === 1) target = blockEnd(withoutRow, blockStart(withoutRow, target));
  const moved = rows.slice(index, index + count).map((item, position) => (position === 0 ? { ...item, depth: finalDepth } : item));
  const next = [...withoutRow.slice(0, target), ...moved, ...withoutRow.slice(target)];
  return next.map((item, position) => (position === 0 && item.depth === 1 ? { ...item, depth: 0 } : item));
}

/** Removes a row. A removed top item's sub-items stay in the menu as top items. */
export function removeRow(rows: MenuRow[], index: number): MenuRow[] {
  const row = rows[index];
  if (!row) return rows;
  const end = row.depth === 0 ? blockEnd(rows, index) : index + 1;
  return [...rows.slice(0, index), ...rows.slice(index + 1, end).map((child) => ({ ...child, depth: 0 as const })), ...rows.slice(end)];
}

/** "2 of 5" for a top item, "under About" for a sub-item. */
export function rowPosition(rows: MenuRow[], index: number): string {
  const row = rows[index]!;
  if (row.depth === 1) return `under ${rows[blockStart(rows, index)]!.label}`;
  const tops = rows.filter((item) => item.depth === 0);
  return `${tops.indexOf(row) + 1} of ${tops.length}`;
}
