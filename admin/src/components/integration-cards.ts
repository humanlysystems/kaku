// The cards of Integrations and Tools › Import: a service's mark, name, state and one action.

import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { href } from "../router";
import { integrationMark, type MarkName } from "./integration-marks";
import type { Region } from "./integrations-types";

type CardState = "on" | "off" | "in-use" | "needs-model";

const STATE_LABEL: Record<CardState, string> = { on: "On", off: "Off", "in-use": "In use", "needs-model": "Needs an AI model" };
const STATE_CLASS: Record<CardState, string> = { on: "pill-ok", off: "pill-muted", "in-use": "pill-ok", "needs-model": "pill-warn" };

export interface CardOptions {
  mark: MarkName;
  title: string;
  /** Import cards have no state. */
  state?: CardState;
  description: string;
  region?: Region;
  action?: { label: string; to: string; short?: boolean; ariaLabel?: string };
}

/** "Worldwide ▾": opens a small card saying who can pay, who gets paid and in which currencies. */
function regionButton(title: string, region: Region): Child[] {
  const popoverId = uid("region");
  const anchorName = `--${popoverId}`;
  const button = h("button", { type: "button", class: "int-region", popovertarget: popoverId, "aria-label": `${title}: ${region.short}. Show where it works` }, region.short, icon("chevronDown", 10, 2.6));
  const facts: [string, string][] = [
    ["Who can pay", region.whoPays],
    ["Who gets paid", region.whoGetsPaid],
    ["Currencies", region.currencies],
  ];
  const card = h(
    "div",
    { id: popoverId, popover: "auto", class: "int-region-pop" },
    h("p", { class: "int-region-title" }, `Where ${title} works`),
    h("dl", { class: "int-region-facts" }, facts.map(([term, detail]) => h("div", {}, h("dt", {}, term), h("dd", {}, detail)))),
    h("p", { class: "int-region-foot" }, "Providers change their lists. ", h("a", { href: region.checkUrl, target: "_blank", rel: "noopener" }, `Check ${title} ↗`)),
  );
  // Anchor names are set from script: the CSP allows no style attributes, but the CSSOM is allowed.
  button.style.setProperty("anchor-name", anchorName);
  card.style.setProperty("position-anchor", anchorName);
  return [button, card];
}

export function card(options: CardOptions): HTMLElement {
  return h(
    "article",
    { class: "int-card" },
    h("div", { class: "int-card-top" }, integrationMark(options.mark), options.state ? h("span", { class: ["pill", "int-pill", STATE_CLASS[options.state]] }, STATE_LABEL[options.state]) : null),
    h("h3", { class: "int-card-title" }, options.title),
    options.region ? regionButton(options.title, options.region) : null,
    h("p", { class: "int-card-text" }, options.description),
    options.action ? h("a", { class: ["int-card-action", options.action.short && "int-card-action-short"], href: href(options.action.to), "aria-label": options.action.ariaLabel }, options.action.label) : null,
  );
}

export function cardGroup(title: string, cards: HTMLElement[], options: { intro?: string; note?: Child; id?: string } = {}): HTMLElement {
  const headingId = options.id ?? uid("int");
  return h(
    "section",
    { class: "int-group", "aria-labelledby": headingId },
    h("h2", { class: "int-group-title", id: headingId }, title),
    options.intro ? h("p", { class: "int-group-intro" }, options.intro) : null,
    h("div", { class: "int-grid" }, cards),
    options.note ? h("p", { class: "int-group-note" }, options.note) : null,
  );
}
