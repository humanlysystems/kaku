// Colour sums for Appearance › Style: the picker's hue, strength and brightness, how well a text reads
// on its background, and the shade that reads when the chosen one does not.

import { luminance } from "../../../src/render/theme-style";

export const HEX = /^#[0-9A-F]{6}$/;
/** What small text needs against its background (WCAG 2.2, 1.4.3). */
export const SMALL_TEXT = 4.5;
/** What an outline that shows where the keyboard is needs against its background (WCAG 2.2, 1.4.11). */
export const OUTLINE = 3;

const CHANNEL_MAX = 255;
const channels = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
export const within = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value));
const toHex = (parts: number[]): string => `#${parts.map((part) => Math.round(within(part, 0, CHANNEL_MAX)).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

export function contrast(one: string, other: string): number {
  const [low, high] = [luminance(one), luminance(other)].sort((left, right) => left - right) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** Hue in degrees, then strength and brightness from 0 to 1. */
export function hsv(hex: string): [number, number, number] {
  const [red, green, blue] = channels(hex).map((value) => value / CHANNEL_MAX) as [number, number, number];
  const max = Math.max(red, green, blue);
  const range = max - Math.min(red, green, blue);
  let sixth = 0;
  if (range && max === red) sixth = ((green - blue) / range + 6) % 6;
  else if (range && max === green) sixth = (blue - red) / range + 2;
  else if (range) sixth = (red - green) / range + 4;
  return [sixth * 60, max ? range / max : 0, max];
}

export function fromHsv(hue: number, strength: number, brightness: number): string {
  const channel = (offset: number) => {
    const at = (offset + hue / 60) % 6;
    return CHANNEL_MAX * (brightness - brightness * strength * within(Math.min(at, 4 - at)));
  };
  return toHex([channel(5), channel(3), channel(1)]);
}

const SHADE_STEP = 0.02;

/** The nearest shade of `hex` that has the contrast `needs` with `ground`, by default that of small text. The hue stays; a darker shade gets stronger, so it does not turn muddy. */
export function readable(hex: string, ground: string, needs = SMALL_TEXT): string {
  const [hue, strength, brightness] = hsv(hex);
  const isDarker = contrast("#000000", ground) > contrast("#FFFFFF", ground);
  for (let share = 0; share <= 1; share += SHADE_STEP) {
    const lighter = toHex(channels(hex).map((value) => value + (CHANNEL_MAX - value) * share));
    const tried = isDarker ? fromHsv(hue, strength && within(strength + share), brightness * (1 - share)) : lighter;
    if (contrast(tried, ground) >= needs) return tried;
  }
  return isDarker ? "#000000" : "#FFFFFF";
}
