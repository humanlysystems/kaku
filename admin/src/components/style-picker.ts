// The colour picker of Appearance › Style: a square for strength and brightness, a hue slider and the
// hex value, with the colour from before beside the one now.

import { h } from "../dom";
import { fromHsv, HEX, hsv, within } from "./style-colours";
import { styled } from "./style-view";

const KEY_STEP = 0.02;
const BIG_KEY_STEP = 0.1;
const LAST_HUE = 359;
const percent = (share: number): number => Math.round(share * 100);

interface PickerOptions {
  hex: string;
  /** The colour shown under Before and now. */
  was: string;
  /** Called once when a drag, a run of arrow keys or typing begins. */
  start: () => void;
  set: (hex: string) => void;
}

export function picker({ hex, was, start, set }: PickerOptions): HTMLElement {
  let [hue, strength, brightness] = hsv(hex);
  let isBegun = false;
  const knob = h("span", { class: "st-knob" });
  const plane = h("div", { class: "st-plane", tabindex: "0", role: "slider", "aria-label": "Strength and brightness", "aria-valuemin": "0", "aria-valuemax": "100" }, knob);
  const slider = h("input", { class: "st-hue", type: "range", min: "0", max: String(LAST_HUE), "aria-label": "Hue" });
  const field = h("input", { class: "inp st-hex", value: hex, "aria-label": "Hex colour", spellcheck: "false", autocomplete: "off", maxlength: 7 });
  const newer = h("span", { class: "st-half" });

  const show = (typed?: string): string => {
    const shown = typed ?? fromHsv(hue, strength, brightness);
    styled(plane, { "--hue": `hsl(${hue} 100% 50%)` });
    styled(knob, { left: `${strength * 100}%`, top: `${(1 - brightness) * 100}%`, background: shown });
    plane.setAttribute("aria-valuenow", String(percent(strength)));
    plane.setAttribute("aria-valuetext", `Strength ${percent(strength)}, brightness ${percent(brightness)}`);
    slider.value = String(Math.round(hue));
    styled(newer, { background: shown });
    if (!typed) {
      field.value = shown;
      field.removeAttribute("aria-invalid");
    }
    return shown;
  };
  const moved = (typed?: string) => {
    if (!isBegun) start();
    isBegun = true;
    set(show(typed));
  };
  const drag = (event: PointerEvent) => {
    const box = plane.getBoundingClientRect();
    strength = within((event.clientX - box.left) / box.width);
    brightness = 1 - within((event.clientY - box.top) / box.height);
    moved();
  };
  const beginAgain = () => (isBegun = false);

  plane.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    plane.setPointerCapture(event.pointerId);
    beginAgain();
    drag(event);
  });
  plane.addEventListener("pointermove", (event) => {
    if (plane.hasPointerCapture(event.pointerId)) drag(event);
  });
  plane.addEventListener("keydown", (event) => {
    const by = event.shiftKey ? BIG_KEY_STEP : KEY_STEP;
    const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] }[event.key];
    if (!to) return;
    event.preventDefault();
    strength = within(strength + to[0]!);
    brightness = within(brightness + to[1]!);
    moved();
  });
  for (const control of [plane, slider, field]) control.addEventListener("focus", beginAgain);
  slider.addEventListener("pointerdown", beginAgain);
  slider.addEventListener("input", () => {
    hue = Number(slider.value);
    moved();
  });
  field.addEventListener("input", () => {
    const typed = field.value.trim().replace(/^#?/, "#").toUpperCase();
    const isWhole = HEX.test(typed);
    field.toggleAttribute("aria-invalid", !isWhole);
    if (!isWhole) return;
    [hue, strength, brightness] = hsv(typed);
    moved(typed);
  });
  show(hex);
  return h("div", { class: "st-picker" }, plane, slider, h("div", { class: "st-values" }, field, h("span", { class: "st-compare", title: "Before and now" }, styled(h("span", { class: "st-half" }), { background: was }), newer)));
}
