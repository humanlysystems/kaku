// The publish step's Format and date fields (PublishFormatPhoto, PublishDatePast and
// PublishedChangeDate mockups): Standard or Photo, Publish now or Set a date for a post that is not
// live yet, and the Published date of one that is.

import { type Child, h, replace, uid } from "../dom";
import { icon } from "../icons";
import { markUnsent } from "../idle";
import { zonedInputs, zonedToIso, zoneHintText } from "./editor-schedule";
import type { EntryFields } from "./editor-types";
import { segmented } from "./ui";

export type Zone = { zone: string; isSite: boolean };

/** The info box under a field, with the mockups' circled i. */
export const infoHint = (id: string, text: Child) => h("p", { class: "ed-info", id }, icon("info", 16, 1.8), h("span", {}, text));

const zoneLine = (zone: Zone) => h("span", { class: ["hint", "ed-when-zone"] }, zoneHintText(zone));

/** "14 March 2026, 08:30" on the clocks of the zone. */
function longLabel(iso: string, zone: string): string {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
  return `${date}, ${zonedInputs(iso, zone).time}`;
}

/** The message under a date and time that do not make a moment, which the main button waits on. */
export const INVALID_DATE_MESSAGE = "Pick a valid date and time.";

interface DateInputs {
  element: HTMLElement;
  date: HTMLInputElement;
  time: HTMLInputElement;
  /** Marks both inputs and shows the message under them while they do not make a valid time. */
  showValidity(valid: boolean): void;
}

function dateInputs(start: { date: string; time: string }, onInput: () => void): DateInputs {
  const dateId = uid("when-date");
  const timeId = uid("when-time");
  const date = h("input", { id: dateId, class: "inp", type: "date", value: start.date, required: true, oninput: onInput });
  const time = h("input", { id: timeId, class: "inp", type: "time", value: start.time, required: true, oninput: onInput });
  const error = h("span", { class: "field-error", role: "alert", hidden: true }, INVALID_DATE_MESSAGE);
  const showValidity = (valid: boolean) => {
    error.hidden = valid;
    for (const input of [date, time]) {
      if (valid) input.removeAttribute("aria-invalid");
      else input.setAttribute("aria-invalid", "true");
    }
  };
  return { element: h("div", {}, h("div", { class: "fld-row" }, h("div", { class: "fld" }, h("label", { for: dateId }, "Date"), date), h("div", { class: "fld" }, h("label", { for: timeId }, "Time"), time)), error), date, time, showValidity };
}

/**
 * Standard or Photo. A post with only photos and no text, whose format nobody chose yet, is set to
 * Photo here, and the hint says why; the author can pick Standard instead.
 */
export function formatField(fields: () => EntryFields, photosOnly: boolean, write: (format: "standard" | "photo") => void): HTMLElement {
  const picked = photosOnly && fields().format === undefined;
  if (picked) write("photo");
  const hintId = uid("format-hint");
  const control = segmented("Format", fields().format === "photo" ? "photo" : "standard", [
    { value: "standard", label: "Standard" },
    { value: "photo", label: "Photo" },
  ]);
  const hint = picked
    ? infoHint(hintId, "Set to Photo because this post has only photos and no text. A photo post shows its photos large, opens them full screen and appears as a picture in lists. Pick Standard to show it like other posts.")
    : null;
  if (hint) control.inputs[1]?.setAttribute("aria-describedby", hintId);
  for (const input of control.inputs) input.addEventListener("change", () => write(control.value() as "standard" | "photo"));
  return h("fieldset", { class: "ed-fieldset" }, h("legend", { class: "ed-legend" }, "Format"), control.element, hint);
}

/** What the Publish time field asks for: now, a date (past publishes dated, future schedules), or nothing valid. */
export type WhenChoice = { kind: "now" } | { kind: "date"; iso: string; future: boolean } | { kind: "invalid" };

export interface WhenField {
  element: HTMLElement;
  choice(): WhenChoice;
  /** The id of the hint the main button is described by while a date is set. */
  hintId: string;
}

/** Publish now or Set a date, for a post that is not live yet (PublishDatePast mockup). */
export function publishTimeField(zone: Zone, onChange: () => void): WhenField {
  const hintId = uid("when-hint");
  const control = segmented("Publish time", "now", [
    { value: "now", label: "Publish now" },
    { value: "date", label: "Set a date" },
  ]);
  const inputs = dateInputs(zonedInputs(new Date().toISOString(), zone.zone), () => (drawHint(), onChange()));
  const hint = h("div");
  const dateArea = h("div", { class: "ed-when-date", hidden: true }, inputs.element, zoneLine(zone), hint);
  const choice = (): WhenChoice => {
    if (control.value() === "now") return { kind: "now" };
    const iso = zonedToIso(inputs.date.value, inputs.time.value, zone.zone);
    return iso ? { kind: "date", iso, future: Date.parse(iso) > Date.now() } : { kind: "invalid" };
  };
  const drawHint = () => {
    const chosen = choice();
    inputs.showValidity(chosen.kind !== "invalid");
    if (chosen.kind !== "date") return replace(hint);
    const label = longLabel(chosen.iso, zone.zone);
    replace(
      hint,
      infoHint(
        hintId,
        chosen.future
          ? `This date is in the future, so the post is scheduled for ${label}. A date in the past publishes it now with that date.`
          : `This date is in the past, so the post goes live now dated ${label}. It takes its place among posts from that date in lists and the feed, not at the top as today’s post. A date in the future schedules it instead.`,
      ),
    );
  };
  for (const input of control.inputs)
    input.addEventListener("change", () => {
      dateArea.hidden = control.value() === "now";
      for (const field of [inputs.date, inputs.time]) markUnsent(field, !dateArea.hidden);
      drawHint();
      onChange();
    });
  return { element: h("fieldset", { class: "ed-fieldset" }, h("legend", { class: "ed-legend" }, "Publish time"), control.element, dateArea), choice, hintId };
}

export interface PublishedDateField {
  element: HTMLElement;
  /** The new date when the author changed it, null when unchanged, undefined when the inputs hold no valid time. */
  changedTo(): string | null | undefined;
  /** The address the post keeps; null when publishing gives it another one. */
  addressIs(staying: string | null): void;
}

/**
 * The date of a published post, which the author may move; its address stays (PublishedChangeDate
 * mockup), unless the author changed that too. `onChange` runs after each edit, so the main button can wait while the inputs are invalid.
 */
export function publishedDateField(publishedAt: string, zone: Zone, address: string | null, onChange: () => void = () => undefined): PublishedDateField {
  const start = zonedInputs(publishedAt, zone.zone);
  const inputs = dateInputs(start, () => (inputs.showValidity(changedTo() !== undefined), markUnsent(inputs.date, inputs.date.value !== start.date), markUnsent(inputs.time, inputs.time.value !== start.time), onChange()));
  const hintId = uid("pubd-hint");
  inputs.date.setAttribute("aria-describedby", hintId);
  const words = h("span", {});
  const addressIs = (staying: string | null) => void (words.textContent = `Changing the date moves the post to its new place in lists and the feed.${staying ? ` Its address stays the same: ${staying}.` : ""}`);
  addressIs(address);
  const changedTo = (): string | null | undefined => {
    if (inputs.date.value === start.date && inputs.time.value === start.time) return null;
    return zonedToIso(inputs.date.value, inputs.time.value, zone.zone) ?? undefined;
  };
  return {
    element: h(
      "div",
      { class: "ed-when-date", role: "group", "aria-label": "Published date" },
      h("span", { class: "ed-legend" }, "Published date"),
      inputs.element,
      zoneLine(zone),
      infoHint(hintId, words),
    ),
    changedTo,
    addressIs,
  };
}
