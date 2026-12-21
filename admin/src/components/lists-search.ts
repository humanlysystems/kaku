// The search field above a list. It waits for a pause in typing before searching, so each keystroke
// does not send a request.

import { h, uid } from "../dom";
import { icon } from "../icons";

const SEARCH_PAUSE_MS = 300;

export function searchBox(label: string, value: string, onSearch: (text: string) => void): HTMLElement {
  const id = uid("search");
  let timer = 0;
  const input = h("input", {
    id,
    type: "search",
    placeholder: label,
    value,
    autocomplete: "off",
    oninput: () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onSearch(input.value.trim()), SEARCH_PAUSE_MS);
    },
  });
  return h("span", { class: "lists-search" }, h("label", { for: id, class: "vh" }, label), h("span", { class: "search" }, icon("search", 15, 2), input));
}

/** A labelled select beside the search field, as in the Posts mockup's Section and Category. */
export function inlineSelect(label: string, value: string, choices: { value: string; label: string }[], onChange: (value: string) => void): HTMLElement {
  const id = uid("filter");
  const select = h("select", { id, class: ["inp", "lists-filter"], onchange: () => onChange(select.value) }, choices.map((choice) => h("option", { value: choice.value, selected: choice.value === value }, choice.label)));
  return h("span", { class: "lists-inline-field" }, h("label", { for: id }, label), select);
}
