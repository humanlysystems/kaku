// Keeps a list's filters, search and page in the address, so Back, reload and shared links land on
// the same view (docs/design.md, "Admin at /ctrl"). Values equal to their default are left out.

import { query } from "../api";
import { adminPath, href } from "../router";

export type QueryValues = Record<string, string | number | undefined>;

/** The admin path of the current screen with these values as its query. */
export function listPath(values: QueryValues, defaults: QueryValues = {}): string {
  const kept: QueryValues = {};
  for (const [key, value] of Object.entries(values)) if (value !== defaults[key]) kept[key] = value;
  return `${adminPath()}${query(kept)}`;
}

/**
 * Writes the view into the address without redrawing the screen. Filter and page changes add a
 * history step; typing in search replaces the current one, so Back skips each keystroke.
 */
export function writeListQuery(values: QueryValues, defaults: QueryValues, mode: "push" | "replace"): void {
  const target = href(listPath(values, defaults));
  if (mode === "push") history.pushState(null, "", target);
  else history.replaceState(null, "", target);
}

/** A whole number from the query, or the fallback when missing or not one of `allowed`. */
export function intParam(params: URLSearchParams, name: string, fallback: number, allowed?: readonly number[]): number {
  const value = Number.parseInt(params.get(name) ?? "", 10);
  if (!Number.isInteger(value) || value < 1) return fallback;
  return allowed && !allowed.includes(value) ? fallback : value;
}

/** Makes chip links change the view in place instead of reloading the screen. */
export function onChipClick(nav: HTMLElement, choose: (index: number) => void): void {
  nav.querySelectorAll("a").forEach((link, index) =>
    link.addEventListener("click", (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      choose(index);
    }),
  );
}
