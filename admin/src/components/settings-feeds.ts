// Settings › Reading › Feeds (SettingsReadingFeeds mockup): what each post in a feed shows, how many
// items each feed keeps, and every feed address with a Copy button. The addresses follow the
// sections being edited on the same tab; the tag row names the most used tag.

import { api } from "../api";
import { selectRow } from "./settings-rows";
import type { SettingsGroups } from "./settings-types";
import { h, s } from "../dom";
import { session } from "../session";

/** The counts the server accepts (FEED_ITEM_CHOICES in src/config.ts). */
const FEED_ITEMS = [10, 20, 50, 100];
const DEFAULT_FEED_ITEMS = 20;
const COPIED_MS = 2000;

interface FeedSection {
  path: string;
  name: string;
  type: "post" | "project";
}

export interface FeedsGroup {
  element: HTMLElement;
  content: HTMLSelectElement;
  items: HTMLSelectElement;
  /** Draws the address rows again after a section is added, renamed or removed. */
  drawAddresses: (sections: FeedSection[]) => void;
}

const siteAddress = (path: string): string => new URL(path, session.config?.siteOrigin || location.origin).href;

const copyMark = () => s("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, s("rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }), s("path", { d: "M5 15V5a2 2 0 0 1 2-2h8" }));
const copiedMark = () => s("svg", { width: 13, height: 13, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.6, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, s("path", { d: "m5 12.5 4.5 4.5L19 7.5" }));

/** A Copy button that shows Copied for a moment and says so to screen readers through `status`. */
function copyButton(path: string, status: HTMLElement): HTMLButtonElement {
  const address = siteAddress(path);
  const control = h("button", { type: "button", class: "feed-copy", "aria-label": `Copy ${address}` }, copyMark(), "Copy");
  control.addEventListener("click", () =>
    void navigator.clipboard.writeText(address).then(
      () => {
        control.replaceChildren(copiedMark(), "Copied");
        control.classList.add("feed-copy-done");
        control.setAttribute("aria-label", `Copied ${address}`);
        status.textContent = `Copied ${address}`;
        window.setTimeout(() => {
          control.replaceChildren(copyMark(), "Copy");
          control.classList.remove("feed-copy-done");
          control.setAttribute("aria-label", `Copy ${address}`);
        }, COPIED_MS);
      },
      // Copying can be refused by the browser; the address stays readable in the row.
      () => (status.textContent = `Copying did not work here. The address is ${address}`),
    ),
  );
  return control;
}

function addressRow(path: string, hint: string, value: HTMLElement): HTMLElement {
  return h("div", { class: "set-row" }, h("span", { class: "set-label" }, h("span", { class: "feed-path" }, path), h("span", { class: "set-hint" }, hint)), value);
}

/** The tag with the most posts, for the tag feed's example row; null when the site has no tags yet. */
async function topTag(): Promise<string | null> {
  const { terms } = await api.get<{ terms: { slug: string; uses: number }[] }>("/terms?kind=tag");
  return [...terms].sort((a, b) => b.uses - a.uses)[0]?.slug ?? null;
}

export function feedsGroup(initial: Pick<SettingsGroups["reading"], "feedContent" | "feedItems">, sections: FeedSection[]): FeedsGroup {
  const content = selectRow("Each post in a feed shows", "Summary uses the post’s excerpt, or its first paragraph when it has none", initial.feedContent, [
    { value: "full", label: "Full text" },
    { value: "excerpt", label: "Summary" },
  ]);
  const items = selectRow("Items in each feed", "The newest posts first", String(initial.feedItems ?? DEFAULT_FEED_ITEMS), FEED_ITEMS.map((count) => ({ value: String(count), label: String(count) })));
  const status = h("span", { class: "vh", role: "status" });
  const addresses = h("div", { class: "set-card" });
  let tag: string | null = null;
  let drawnSections = sections;
  const drawAddresses = (current: FeedSection[]) => {
    drawnSections = current;
    const tagRow = tag ? [addressRow(`/tag/${tag}/feed.xml`, `Atom, entries tagged ${tag}. Every tag in use on the site has one at /tag/<name>/feed.xml`, copyButton(`/tag/${tag}/feed.xml`, status))] : [];
    addresses.replaceChildren(
      addressRow("/feed.xml", "Atom, the newest posts and notes", copyButton("/feed.xml", status)),
      addressRow("/rss.xml", "RSS 2.0, the newest posts and notes", copyButton("/rss.xml", status)),
      addressRow("/feed and /rss", "The addresses WordPress and Ghost use, so readers who follow an old site keep getting posts", h("span", { class: "set-value" }, "Redirect to /rss.xml")),
      ...current.map((section) => addressRow(`${section.path}/feed.xml`, `Atom, ${section.type === "project" ? "projects" : "posts"} in ${section.name}`, copyButton(`${section.path}/feed.xml`, status))),
      ...tagRow,
    );
  };
  drawAddresses(sections);
  void topTag().then(
    (slug) => {
      tag = slug;
      drawAddresses(drawnSections);
    },
    // Without the tag list the other addresses still show; the tag row is left out.
    () => undefined,
  );
  const element = h(
    "section",
    { class: "set-group", "aria-label": "Feeds" },
    h("h2", { class: "set-group-title" }, "Feeds"),
    h("div", { class: "set-card" }, content.element, items.element),
    h("h3", { class: "feed-subtitle" }, "Addresses"),
    addresses,
    status,
    h("p", { class: "set-note" }, "Copy gives the full address. Every page names the site feed in its head so feed readers find it, and section and tag pages also name their own."),
  );
  return { element, content: content.select, items: items.select, drawAddresses };
}
