// Colours a theme draws that no eye catches in review: an accent the owner can choose that is unreadable where the
// theme puts it, and a background line a browser drops because the plain colour is not in its last layer.

import { describe, expect, it } from "vitest";
import { MANIFESTS } from "../themes/manifests";
import { styleVariables } from "../src/render/document";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { DEFAULT_SETTINGS } from "../src/db/settings";

/** WCAG 2.2, 1.4.3: text below 24 px. */
const READABLE = 4.5;

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: string, other: string): number {
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe("an accent on a dark background", () => {
  // The dark surfaces that hold text in the accent: Minimal's dark page, Reference's dark panel, Corridor's rail. Below
  // this luminance the theme's own mix with white stays too dark, so the manifest has to name a lighter tone.
  const NEAR_BLACK = 0.02;
  const SURFACES = { minimal: { surface: "#121214", mixes: true }, reference: { surface: "#1E2522", mixes: true }, corridor: { surface: "#17150F", mixes: false } } as const;
  for (const [name, { surface, mixes }] of Object.entries(SURFACES)) {
    it(`can be read in ${name}, whichever the owner picks`, () => {
      const manifest = MANIFESTS[name as keyof typeof SURFACES];
      for (const accent of manifest.accents) {
        const css = styleVariables({ ...DEFAULT_SETTINGS.appearance, accent } as never, manifest.accentsOnDark);
        const onDark = /--accent-on-dark:(#[0-9A-Fa-f]{6})/.exec(css)?.[1];
        if (!onDark && mixes && luminance(accent) > NEAR_BLACK) continue;
        expect(contrast(onDark ?? accent, surface), `${name} ${accent}`).toBeGreaterThanOrEqual(READABLE);
      }
    });
  }
});

describe("the stylesheets", () => {
  it("have the plain colour of a background in its last layer, or the browser drops the line", () => {
    const dropped: string[] = [];
    for (const [name, theme] of Object.entries(BUNDLED_THEMES)) {
      const css = JSON.stringify(theme);
      for (const [line] of css.matchAll(/background: *(?:var\(--[a-z-]+\)|#[0-9A-Fa-f]{3,8}) +(?:radial|linear)-gradient[^;}]*\)[^;,}()]*, *(?:radial|linear)-gradient[^;}]*/g)) dropped.push(`${name}: ${line.slice(0, 80)}`);
    }
    expect(dropped).toEqual([]);
  });
});
