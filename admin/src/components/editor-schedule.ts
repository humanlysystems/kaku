// Scheduling (PublishSchedule mockup): choosing a date and time in the site's time zone, the card for
// a post that is already scheduled, and the answer when a cancel arrives after it went live.

import { ApiError } from "../api";
import { h, uid } from "../dom";
import { hold } from "../holds";
import { markUnsent } from "../idle";
import { can, refreshSiteTimeZone } from "../session";
import { busy, button, notice } from "./ui";

const DEFAULT_HOUR = "09:00";
const MS_PER_DAY = 86_400_000;

/**
 * The site's time zone, in which every publishing date is chosen (docs/design.md), read from /me so
 * authors and editors use it as owners do. It is read afresh each time date controls open, since a
 * change in Settings › General would otherwise apply only after a reload. The browser's own zone stands
 * in only if /me gave none.
 */
export async function scheduleZone(): Promise<{ zone: string; isSite: boolean }> {
  const siteZone = await refreshSiteTimeZone();
  return siteZone ? { zone: siteZone, isSite: true } : { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, isSite: false };
}

/** The line under a date: the zone it is in, and where to change it for the people who can. */
export const zoneHintText = (zone: { zone: string; isSite: boolean }): string =>
  zone.isSite ? `Site time zone: ${zone.zone}.${can("settings") ? " Change it in Settings › General." : ""}` : `Your time zone: ${zone.zone}.`;

function wallClockParts(instant: number, zone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(instant));
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
}

/** How far a zone's clock is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(instant: number, zone: string): number {
  const parts = wallClockParts(instant, zone);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) - instant;
}

/** "2026-12-24" and "09:00" on the clocks of `zone`, as a UTC ISO time. */
export function zonedToIso(date: string, time: string, zone: string): string | null {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  if (!year || !month || !day || hour === undefined || minute === undefined || Number.isNaN(hour) || Number.isNaN(minute)) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Twice, so a time near a daylight-saving change settles on the offset in force at that moment.
  const first = wall - zoneOffset(wall, zone);
  return new Date(wall - zoneOffset(first, zone)).toISOString();
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** The date and time of an instant on the clocks of `zone`, as input values. */
export function zonedInputs(iso: string, zone: string): { date: string; time: string } {
  const parts = wallClockParts(Date.parse(iso), zone);
  return { date: `${parts.year}-${pad(parts.month!)}-${pad(parts.day!)}`, time: `${pad(parts.hour!)}:${pad(parts.minute!)}` };
}

/** "24 Dec at 09:00" in the given zone. */
export function zonedLabel(iso: string, zone: string): string {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "short" }).format(new Date(iso));
  return `${date} at ${zonedInputs(iso, zone).time}`;
}

export interface ChooseTimeOptions {
  title: string;
  zone: { zone: string; isSite: boolean };
  initial: string | null;
  onSchedule: (iso: string) => Promise<void>;
  onCancel: () => void;
}

/** Card 1: choose a time. */
export function chooseTimeCard(options: ChooseTimeOptions): HTMLElement {
  const start = options.initial ? zonedInputs(options.initial, options.zone.zone) : { ...zonedInputs(new Date(Date.now() + MS_PER_DAY).toISOString(), options.zone.zone), time: DEFAULT_HOUR };
  const dateId = uid("date");
  const timeId = uid("time");
  const dateInput = h("input", { id: dateId, class: "inp", type: "date", value: start.date, required: true });
  const timeInput = h("input", { id: timeId, class: "inp", type: "time", value: start.time, required: true });
  const freezeNote = h("p", { class: ["ed-sched-text", "ed-sched-small"] });
  const drawFreezeNote = () =>
    (freezeNote.textContent = `Kaku saves the changes exactly as they are now. Edits you make after scheduling stay unpublished at ${timeInput.value || "that time"} unless you schedule again.`);
  timeInput.addEventListener("input", drawFreezeNote);
  // The server gets the time only with Schedule.
  for (const [input, value] of [[dateInput, start.date], [timeInput, start.time]] as const) input.addEventListener("input", () => markUnsent(input, input.value !== value));
  drawFreezeNote();
  const error = h("div", { class: "ed-sched-error" });
  const schedule = button("Schedule", () => {
    const iso = zonedToIso(dateInput.value, timeInput.value, options.zone.zone);
    if (!iso || Date.parse(iso) <= Date.now()) return error.replaceChildren(notice("Pick a time in the future.", "danger"));
    error.replaceChildren();
    void busy(schedule, () => options.onSchedule(iso));
  });
  return h(
    "div",
    { class: "ed-sched-card" },
    h("h2", { class: "ed-sched-title" }, options.title),
    h("div", { class: ["fld-row", "ed-sched-when"] }, h("div", { class: "fld" }, h("label", { for: dateId }, "Date"), dateInput), h("div", { class: "fld" }, h("label", { for: timeId }, "Time"), timeInput)),
    h("span", { class: "hint" }, zoneHintText(options.zone)),
    freezeNote,
    error,
    h("div", { class: "ed-sched-actions" }, schedule, button("Cancel", options.onCancel, { kind: "btn2" })),
  );
}

export interface ScheduledOptions {
  title: string;
  scheduledFor: string;
  zone: { zone: string; isSite: boolean };
  sectionName: string;
  liveSince: string | null;
  /** Set when the working copy was saved after scheduling: when the scheduled copy was saved, if that is known, and what the entry is. */
  editedSince: { savedAt: string | null; noun: string } | null;
  onAgain: () => Promise<void>;
  onChangeTime: () => void;
  onPublishNow: () => Promise<void>;
  onCancelSchedule: () => Promise<void>;
  onUnpublish: () => void;
  /** After a cancel that came too late: reload the entry, which is now published. */
  onKeepPublished: () => Promise<void>;
}

/** The changes went live before the cancel reached the site. */
export const isTooLate = (error: unknown): boolean => error instanceof ApiError && error.body.code === "already_published";

/** Card 3: the cancel reached the site after the changes went live. */
function tooLateCard(options: ScheduledOptions): HTMLElement {
  const titleId = uid("late");
  const bodyId = `${titleId}-body`;
  const keep: HTMLButtonElement = button("Keep it published", () => void busy(keep, options.onKeepPublished));
  return h(
    "div",
    { class: ["ed-sched-card", "ed-sched-late"], role: "alertdialog", "aria-labelledby": titleId, "aria-describedby": bodyId },
    h("h2", { class: "ed-sched-title", id: titleId }, `The changes to “${options.title}” were already published`),
    h("p", { class: "ed-sched-text", id: bodyId }, `They went live at ${zonedInputs(options.scheduledFor, options.zone.zone).time}, before the cancel reached the site, so the schedule could not be cancelled. To go back, restore the earlier version from Revisions and publish it, or unpublish the post.`),
    h("div", { class: "ed-sched-actions" }, keep, button("Unpublish…", options.onUnpublish, { kind: "btn2" })),
  );
}

/** Card 2: already scheduled. */
export function scheduledCard(options: ScheduledOptions): HTMLElement {
  const card = h("div", { class: "ed-sched-card" });
  /** One of these at a time: a second one would take in what is typed after it was pressed. */
  const alone = (control: HTMLButtonElement, action: () => Promise<void>) => {
    void busy(control, action).finally(hold([card]));
  };
  const again: HTMLButtonElement = button("Schedule again with edits", () => alone(again, options.onAgain));
  const now: HTMLButtonElement = button("Publish now", () => alone(now, options.onPublishNow), { kind: "btn2" });
  const cancel: HTMLButtonElement = button(
    "Cancel schedule",
    () =>
      alone(cancel, async () => {
        try {
          await options.onCancelSchedule();
        } catch (error) {
          if (!isTooLate(error)) throw error;
          card.replaceWith(tooLateCard(options));
        }
      }),
    { kind: "btn2", extraClass: "ed-danger-text" },
  );
  card.append(
    h("div", { class: "ed-sched-head" }, h("h2", { class: "ed-sched-title" }, options.title), h("span", { class: ["pill", "pill-scheduled"] }, "Scheduled")),
    h(
      "p",
      { class: "ed-sched-text" },
      "Publishes on ",
      h("strong", {}, zonedLabel(options.scheduledFor, options.zone.zone)),
      ` (${options.zone.zone})${options.sectionName ? ` in ${options.sectionName}` : ""}. `,
      options.liveSince ? `Until then visitors see the version live since ${options.liveSince}.` : "Until then it is not on the site.",
    ),
    options.editedSince
      ? h("p", { class: ["ed-sched-text", "ed-sched-small", "ed-sched-note"], role: "note" }, `You have edited the ${options.editedSince.noun} since you scheduled the changes. ${options.editedSince.savedAt ? `The scheduled copy is the one saved on ${options.editedSince.savedAt}; schedule` : "Schedule"} again to include your edits.`)
      : "",
    h("div", { class: "ed-sched-actions" }, again, button("Change time", options.onChangeTime, { kind: "btn2" }), now, cancel),
    h("span", { class: "hint" }, options.liveSince ? "Cancelling keeps the live version and leaves your changes unpublished." : "Cancelling leaves the post as a draft."),
  );
  return card;
}
