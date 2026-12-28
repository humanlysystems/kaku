// The rail's colour switch (Rail mockup): one icon that shows the current choice and flips between light
// and dark when pressed. Resting the pointer on it, or reaching it with the keyboard, slides the other
// two choices up above it. On a phone (RailPhone mockup) a press shows the other two below it instead, as
// there is no hover.

import { api, SHARED_ANSWER_WITHIN_MS } from "../api";
import { h, replace } from "../dom";
import { icon, type IconName } from "../icons";
import { type AdminTheme, changeMe, session } from "../session";
import { isOnPhone } from "./rail-menus";
import { errorMessage, toast } from "./ui";

const OPEN_DELAY_MS = 100;
const LEAVE_GRACE_MS = 250;

/** From the top down, as they stack above the current one; the other way round below it on a phone. */
const CHOICES: { value: AdminTheme; label: string; icon: IconName }[] = [
  { value: "auto", label: "Automatic", icon: "automatic" },
  { value: "dark", label: "Dark", icon: "dark" },
  { value: "light", label: "Light", icon: "light" },
];

/** A choice that waits for the one on its way to be stored. */
let waiting: AdminTheme | null = null;
let sending: Promise<void> | null = null;

/** One at a time, as two on their way together could be stored in either order. Only the latest choice matters. */
async function sendChoices(): Promise<void> {
  while (waiting) {
    const adminTheme = waiting;
    waiting = null;
    try {
      await api.put("/me", { adminTheme }, { timeoutMs: SHARED_ANSWER_WITHIN_MS });
    } catch (error) {
      if (!waiting) toast(errorMessage(error), "error");
    }
  }
  sending = null;
  // Colours that were not stored stay on this page as they were picked; the message has said so.
  if (session.me) changeMe("adminTheme", session.me.adminTheme, true);
}

/** Stores the colours in the person's account, from the rail and from Your account. On a page kept for copying there is no session to store them in. */
export async function saveColours(theme: AdminTheme): Promise<void> {
  if (!session.me) return;
  changeMe("adminTheme", theme, false);
  waiting = theme;
  sending ??= sendChoices();
  await sending;
}

/** Where the pointer has the switch, so a rail that is drawn again can go on from there. */
export type SwitchState = "opening" | "up" | "leaving" | null;

export interface ColourSwitch {
  element: HTMLElement;
  current: () => SwitchState;
  resume: (state: SwitchState) => void;
}

/** `onPick` applies and saves a choice; `onOpen` runs as the choices slide up. */
export function colourSwitch(initial: AdminTheme, onPick: (theme: AdminTheme) => void, onOpen: () => void): ColourSwitch {
  let current = initial;
  let state: SwitchState = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const others = h("div", {});
  const now = h("button", { type: "button", class: "rail-mode-now", onclick: () => (isOnPhone() ? toggle() : pick(document.documentElement.dataset.theme === "dark" ? "light" : "dark")) });
  const above = h("div", { class: "rail-mode-others" }, others);
  const element = h("div", { class: "rail-mode", role: "group", "aria-label": "Colours" }, h("div", { class: "rail-mode-pill" }, ...(isOnPhone() ? [now, above] : [above, now])));

  function lift(up: boolean): void {
    clearTimeout(timer);
    state = up ? "up" : null;
    element.classList.toggle("is-up", up);
    // Without a pointer to leave it, a press elsewhere or Escape closes it. Listens only while it is out.
    document.removeEventListener("pointerdown", pressOutside);
    document.removeEventListener("keydown", closeOnEscape);
    if (!isOnPhone()) return;
    now.setAttribute("aria-expanded", String(up));
    if (!up) return;
    document.addEventListener("pointerdown", pressOutside);
    document.addEventListener("keydown", closeOnEscape);
  }
  function pressOutside(event: Event): void {
    if (!element.contains(event.target as Node | null)) lift(false);
  }
  function closeOnEscape(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    lift(false);
    now.focus({ preventScroll: true });
  }
  function toggle(): void {
    const up = state !== "up";
    if (up) onOpen();
    lift(up);
  }
  function openSoon(): void {
    clearTimeout(timer);
    if (state !== "up" && state !== "leaving") state = "opening";
    timer = setTimeout(() => {
      onOpen();
      lift(true);
    }, OPEN_DELAY_MS);
  }
  function closeSoon(): void {
    clearTimeout(timer);
    state = state === "opening" || state === null ? null : "leaving";
    timer = setTimeout(() => lift(false), LEAVE_GRACE_MS);
  }
  /** A new element under a resting pointer hears of it only once it moves, and not at all if that takes it away. */
  function resume(from: SwitchState): void {
    if (!from) return;
    if (isOnPhone()) return lift(true);
    if (from === "opening") openSoon();
    else lift(true);
    if (from === "leaving") return closeSoon();
    document.addEventListener("pointermove", (event) => !element.contains(event.target as Node | null) && closeSoon(), { once: true });
  }
  function pick(theme: AdminTheme): void {
    current = theme;
    onPick(theme);
    draw();
  }
  function draw(): void {
    const chosen = CHOICES.find((choice) => choice.value === current)!;
    replace(now, icon(chosen.icon, 19));
    now.setAttribute("title", chosen.label);
    now.setAttribute("aria-label", `Colours: ${chosen.label}${isOnPhone() ? "" : ". Switch light and dark"}`);
    if (isOnPhone()) now.setAttribute("aria-expanded", String(state === "up"));
    const rest = CHOICES.filter((choice) => choice !== chosen);
    replace(
      others,
      ...(isOnPhone() ? rest.reverse() : rest).map((choice) =>
        h("button", { type: "button", title: choice.label, "aria-label": choice.label, onclick: () => choose(choice.value) }, icon(choice.icon, 19)),
      ),
    );
  }
  function choose(theme: AdminTheme): void {
    pick(theme);
    lift(false);
    // The pressed button is gone once the choices are drawn again, so the focus moves to the one that stays.
    now.focus({ preventScroll: true });
  }

  element.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse" && !isOnPhone()) openSoon();
  });
  element.addEventListener("pointerleave", () => {
    if (!isOnPhone()) closeSoon();
  });
  element.addEventListener("focusin", (event) => {
    if (!isOnPhone() && (event.target as Element).matches(":focus-visible")) lift(true);
  });
  element.addEventListener("focusout", (event) => {
    if (!element.contains(event.relatedTarget as Node | null)) lift(false);
  });
  draw();
  return { element, current: () => state, resume };
}
