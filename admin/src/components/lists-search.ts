// The search field above a list. It waits for a pause in typing before searching, so each keystroke
// does not send a request.

import { h, uid } from "../dom";
import { icon } from "../icons";
import { screenGuard } from "../router";

const SEARCH_PAUSE_MS = 300;

/**
 * Runs `search` after a pause in typing, unless the screen was left meanwhile: a search writes itself into
 * the address, and after a sign-out it could name a visitor there.
 */
export function afterTypingPause(search: () => void, pauseMs = SEARCH_PAUSE_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    const stillHere = screenGuard();
    timer = setTimeout(() => stillHere() && search(), pauseMs);
  };
}

export function searchBox(label: string, value: string, onSearch: (text: string) => void): HTMLElement {
  const id = uid("search");
  const input = h("input", {
    id,
    type: "search",
    placeholder: label,
    value,
    autocomplete: "off",
    oninput: afterTypingPause(() => onSearch(input.value.trim())),
  });
  return h("span", { class: "lists-search" }, h("label", { for: id, class: "vh" }, label), h("span", { class: "search" }, icon("search", 15, 2), input));
}

/** A labelled select beside the search field, as in the Posts mockup's Section and Category. */
export function inlineSelect(label: string, value: string, choices: { value: string; label: string }[], onChange: (value: string) => void): HTMLElement {
  const id = uid("filter");
  const select = h("select", { id, class: ["inp", "lists-filter"], dataset: { viewOnly: "" }, onchange: () => onChange(select.value) }, choices.map((choice) => h("option", { value: choice.value, selected: choice.value === value }, choice.label)));
  return h("span", { class: "lists-inline-field" }, h("label", { for: id }, label), select);
}
