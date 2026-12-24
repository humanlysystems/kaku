// Fields of the publish step (Publish and PublishPage mockups): tag chips, the address with its live
// check, search fields with counters, and the search result preview.

import { api, query } from "../api";
import { h, replace, uid } from "../dom";

/** Search engines show about this many characters; the server allows more (see SEO_LIMITS). */
export const SEO_GUIDANCE = { title: 60, description: 160 } as const;
/** Kept in step with ENTRY_LIMITS on the server. */
export const SEO_LIMITS = { title: 120, description: 320 } as const;
export const MAX_TAGS = 5;
const MAX_TAG_CHARS = 60;
const SLUG_MAX_CHARS = 120;
/** Wait this long after the last keystroke before asking the server about an address. */
const SLUG_CHECK_DELAY_MS = 350;

export interface FollowingValue {
  /** What is stored; empty while the field follows its fallback. */
  stored: string;
  /** The text the site uses while nothing is stored. */
  fallback: () => string;
  max: number;
  /** Gets the person's own text, or "" while the field follows its fallback. */
  onInput: (value: string) => void;
}

/**
 * Shows the text in use as the field's value, whether it is the person's own or the fallback, and
 * stores only their own, so an untouched field keeps following the title or excerpt. The returned
 * function shows the fallback again after it changed.
 */
function followFallback(input: HTMLInputElement | HTMLTextAreaElement, value: FollowingValue): () => void {
  let isOwn = value.stored !== "";
  let shownFallback = "";
  const showFallback = () => {
    if (isOwn) return;
    // Cut to the field's limit: the server refuses anything longer once the person edits it.
    input.value = value.fallback().slice(0, value.max);
    // Read back, because a one-line field drops line breaks.
    shownFallback = input.value;
  };
  input.value = value.stored;
  showFallback();
  input.addEventListener("input", () => {
    isOwn = input.value !== "" && input.value !== shownFallback;
    value.onInput(isOwn ? input.value : "");
  });
  input.addEventListener("blur", showFallback);
  return showFallback;
}

/** A text field drawn as a single underline, in the writing font (preview title and description). */
export function underlineField(label: string, options: FollowingValue & { hint: string; big?: boolean }): { element: HTMLElement; refresh: () => void } {
  const id = uid("field");
  const hintId = `${id}-hint`;
  const input = h("input", { id, class: ["ed-u", options.big ? "ed-u-big" : "ed-u-small"], type: "text", maxlength: options.max, "aria-describedby": hintId });
  const refresh = followFallback(input, options);
  return { element: h("div", { class: "fld" }, h("label", { for: id }, label), input, h("span", { class: "hint", id: hintId }, options.hint)), refresh };
}

/** The site's tag names, for the tag field's suggestions; none when they cannot be read. */
export const tagNames = (): Promise<string[]> => api.get<{ terms: { name: string }[] }>("/terms?kind=tag").then((data) => data.terms.map((term) => term.name), () => []);

/** Tags as removable chips with a field to add more, up to five. */
export function tagField(initial: string[], suggestions: Promise<string[]>, onChange: (tags: string[]) => void, hint?: string): HTMLElement {
  const id = uid("tags");
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const tags = [...initial];
  const input = h("input", { id, class: "ed-tag-input", type: "text", placeholder: "Add a tag", list: listId, maxlength: MAX_TAG_CHARS, autocomplete: "off", "aria-describedby": hint ? hintId : undefined });
  const datalist = h("datalist", { id: listId });
  const box = h("div", { class: "ed-tags" });
  void suggestions.then((names) => replace(datalist, names.map((name) => h("option", { value: name }))));
  const draw = () => {
    replace(
      box,
      tags.map((tag, index) =>
        h(
          "span",
          { class: "ed-tag" },
          tag,
          h("button", { type: "button", class: "ed-tag-remove", "aria-label": `Remove tag ${tag}`, onclick: () => (tags.splice(index, 1), changed(), input.focus()) }, "×"),
        ),
      ),
      input,
    );
    input.disabled = tags.length >= MAX_TAGS;
    input.placeholder = tags.length >= MAX_TAGS ? "Five tags at most" : "Add a tag";
  };
  const changed = () => {
    draw();
    onChange([...tags]);
  };
  const add = () => {
    const tag = input.value.replace(/,/g, "").trim();
    input.value = "";
    if (!tag || tags.length >= MAX_TAGS || tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) return;
    tags.push(tag);
    changed();
    input.focus();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      add();
    } else if (event.key === "Backspace" && !input.value && tags.length) {
      tags.pop();
      changed();
      input.focus();
    }
  });
  input.addEventListener("blur", add);
  draw();
  return h("div", { class: "fld" }, h("label", { for: id }, "Tags ", h("span", { class: "ed-light" }, `(up to ${MAX_TAGS})`)), box, datalist, hint ? h("span", { class: "hint", id: hintId }, hint) : null);
}

/** An address made from a title, as WordPress and Ghost do: "Notes on Slow Mornings" → "notes-on-slow-mornings". */
export function slugFromTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_CHARS)
    .replace(/-+$/, "");
}

interface SlugCheck {
  ok: boolean;
  reason?: string;
  suggestion?: string;
}

/**
 * The address field. Each change is checked with the server; only an address that is free reaches
 * `onValid`, so an autosave never carries a taken address.
 */
export function slugField(entryId: string, saved: string, suggested: string, host: string, onValid: (slug: string) => void, onTyping: (slug: string) => void): HTMLElement {
  const id = uid("slug");
  const messageId = `${id}-message`;
  const input = h("input", { id, class: "ed-slug-input", type: "text", value: suggested, maxlength: SLUG_MAX_CHARS, autocomplete: "off", spellcheck: "false", "aria-describedby": messageId });
  const message = h("span", { class: "ed-slug-message", id: messageId, "aria-live": "polite" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  const useSuggestion = (suggestion: string) => {
    input.value = suggestion;
    void check();
  };
  async function check(): Promise<void> {
    const slug = input.value.trim().toLowerCase();
    onTyping(slug);
    const ticket = ++asked;
    if (slug === saved) return void (replace(message), input.removeAttribute("aria-invalid"), onValid(slug));
    const result = await api.get<SlugCheck>(`/slug-check${query({ slug, entry: entryId })}`).catch(() => ({ ok: false, reason: "The address could not be checked. Try again." }) as SlugCheck);
    if (ticket !== asked) return;
    if (result.ok) {
      input.removeAttribute("aria-invalid");
      replace(message, h("span", { class: "ed-slug-ok" }, "This address is free."));
      onValid(slug);
      return;
    }
    input.setAttribute("aria-invalid", "true");
    replace(
      message,
      h("span", { class: "field-error" }, result.reason ?? "That address cannot be used."),
      result.suggestion ? [" ", h("button", { type: "button", class: "ed-link-button", onclick: () => useSuggestion(result.suggestion!) }, `Use ${result.suggestion}`)] : null,
    );
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => void check(), SLUG_CHECK_DELAY_MS);
  });
  if (suggested !== saved) void check();
  return h("div", { class: "fld" }, h("label", { for: id }, "Address"), h("span", { class: "ed-slug" }, h("span", { class: "ed-slug-host" }, `${host}/`), input), message);
}

/** A search field with the "34 / 60" counter from the mockup: green within the guidance, amber past it. */
export function counterField(label: string, options: FollowingValue & { guidance: number; rows?: number }): { element: HTMLElement; refresh: () => void } {
  const id = uid("seo");
  const input = options.rows
    ? h("textarea", { id, class: "inp", rows: options.rows, maxlength: options.max })
    : h("input", { id, class: "inp", type: "text", maxlength: options.max });
  const counter = h("span", { class: "ed-counter" });
  const update = () => {
    const length = input.value.length;
    counter.textContent = `${length} / ${options.guidance}`;
    counter.setAttribute("aria-label", `${length} of ${options.guidance} characters`);
    counter.classList.toggle("ed-counter-over", length > options.guidance);
  };
  const showFallback = followFallback(input, options);
  const refresh = () => (showFallback(), update());
  // After followFallback's own listener, so the count is of what the field shows.
  for (const event of ["input", "blur"]) input.addEventListener(event, update);
  update();
  return { element: h("div", { class: "fld" }, h("span", { class: "ed-counter-row" }, h("label", { for: id }, label), counter), input), refresh };
}

export interface SearchPreview {
  element: HTMLElement;
  update: (values: { path: string; title: string; description: string }) => void;
}

/** How the entry might look in search results. */
export function searchPreview(host: string): SearchPreview {
  const url = h("span", { class: "ed-sp-url" });
  const title = h("span", { class: "ed-sp-title" });
  const description = h("span", { class: "ed-sp-desc" });
  const element = h("div", { class: "ed-sp", role: "group", "aria-label": "Search result preview" }, url, title, description);
  return {
    element,
    update: (values) => {
      url.textContent = `${host} › ${values.path.replace(/^\//, "")}`;
      title.textContent = values.title;
      description.textContent = values.description;
    },
  };
}
