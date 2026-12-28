// The built-in theme cards in Appearance › Themes against the Appearance mockup: the same themes in the
// same order, the same name and line under it, the same home page line, and the same fact rows under
// All. The values that come from each theme's theme.json (colours, layouts, kind, fonts) are not
// compared here; they follow the theme itself.

import { beforeAll, describe, expect, it } from "vitest";
import mockup from "../docs/design/Appearance.dc.html?raw";
import { THEME_NAMES } from "../src/db/settings";
import { installFakeDocument } from "./fake-dom";

installFakeDocument();

let themes: typeof import("#admin/components/appearance-themes");
let tab: typeof import("#admin/components/appearance-themes-tab");

beforeAll(async () => {
  [themes, tab] = await Promise.all([import("#admin/components/appearance-themes"), import("#admin/components/appearance-themes-tab")]);
});

interface MockCard {
  name: string;
  description: string;
  facts: [string, string][];
}

const text = (html: string): string => html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();

/** The cards under Built in, read from the mockup's markup: each h3, the line after it and its dt/dd pairs. */
function mockCards(): MockCard[] {
  const builtIn = mockup.slice(mockup.indexOf(">Built in<"), mockup.indexOf("Built-in themes ship with Kaku"));
  return builtIn
    .split(/<h3[^>]*>/)
    .slice(1)
    .map((card) => {
      const name = text(card.slice(0, card.indexOf("</h3>")));
      const description = text(/<span[^>]*>([^<]*)<\/span>/.exec(card.slice(card.indexOf("</h3>")))![1]!);
      const facts = [...card.matchAll(/<dt[^>]*>(.*?)<\/dt>\s*<dd[^>]*>(.*?)<\/dd>/gs)].map((match): [string, string] => [text(match[1]!), text(match[2]!)]);
      return { name, description, facts };
    });
}

describe("the built-in theme cards", () => {
  it("come in the mockup's order, with its names and lines", () => {
    const cards = mockCards();
    expect(cards.length).toBe(themes.THEMES.length);
    expect(themes.THEMES.map((theme) => theme.label)).toEqual(cards.map((card) => card.name));
    expect(themes.THEMES.map((theme) => theme.description)).toEqual(cards.map((card) => card.description));
    // The server's list of theme names keeps the same order.
    expect([...THEME_NAMES]).toEqual(themes.THEMES.map((theme) => theme.name));
  });

  it("list the fact rows the mockup gives each card under All, with its home page line", () => {
    for (const [index, card] of mockCards().entries()) {
      const theme = themes.THEMES[index]!;
      expect(tab.factRows(theme, false).map(([term]) => term), card.name).toEqual(card.facts.map(([term]) => term));
      const homePage = card.facts.find(([term]) => term === "Home page");
      if (homePage) expect(theme.homePage, card.name).toBe(homePage[1]);
      const menu = card.facts.find(([term]) => term === "Header menu");
      if (menu) expect(tab.factRows(theme, false).find(([term]) => term === "Header menu"), card.name).toEqual(menu);
    }
  });

  it("name the places each theme can draw the header menu", () => {
    const places = (name: string) => themes.menuPlacesText(themes.THEMES.find((theme) => theme.name === name)!);
    expect([places("byline"), places("index"), places("minimal")]).toEqual(["top only", "left or right", "top, left or right"]);
    expect(themes.THEMES.filter((theme) => theme.menuPlaces.length === 1)).toHaveLength(21);
  });

  it("take a place the theme cannot draw as the theme's own, and leave off alone", () => {
    const at = (name: string, saved: string) => themes.menuPlacementIn(themes.THEMES.find((theme) => theme.name === name)!, saved);
    expect([at("byline", "left"), at("byline", "off"), at("index", "top"), at("index", "left"), at("minimal", "right")]).toEqual(["top", "off", "right", "left", "right"]);
    expect(themes.menuPlacementIn({ menuDefault: "off", menuPlaces: ["left"] }, "top")).toBe("left");
  });

  it("list kind and fonts under a category", () => {
    for (const theme of themes.THEMES) expect(tab.factRows(theme, true).map(([term]) => term)).toEqual(["Kind", "Fonts"]);
  });
});
