// Each theme opens with its own layouts, colours and fonts. What the owner changes in a theme belongs to that theme
// and is back when they return to it. A home page they set out themselves stays as it is in every theme. The theme
// preview shows the settings a change to the theme saves.

import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { HomeBlock, Section, SettingsGroups, ThemeName } from "../src/db/settings";
import { manifestFor } from "../themes/manifests";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

type Choices = Record<string, { mode: string; accent: string; headingFont: string; bodyFont: string; layouts: Record<string, { layout: string; layoutOptions: object }> }>;

/** What Appearance sends for a theme the site has not used: the theme and its first choices. */
function firstChoices(theme: ThemeName) {
  const manifest = manifestFor(theme);
  return { theme, mode: manifest.defaultMode, accent: manifest.accents[0]!, headingFont: manifest.fonts.heading[0]!, bodyFont: manifest.fonts.body[0]! };
}

let cookie = "";
const readSettings = async () => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings;
const readAppearance = async () => (await (await call("/ctrl/api/appearance", { cookie })).json()) as { sections: Section[]; themeChoices: Choices };

async function put<T>(path: string, body: object): Promise<T> {
  const response = await call(`/ctrl/api${path}`, { method: "PUT", cookie, body });
  expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
  return (await response.json()) as T;
}

const post = { type: "post", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: false, showDates: true };
const SECTIONS = [{ ...post, path: "/journal", name: "Journal" }, { ...post, type: "project", layout: "cards", path: "/work", name: "Work" }];
const OWN_HOME: HomeBlock[] = [{ kind: "latest", section: "/journal", count: 8 }, { kind: "intro" }, { kind: "notes", count: 4 }, { kind: "page", entryId: "kept-page" }];

describe("changing theme", () => {
  beforeAll(async () => {
    cookie = await signedInAs("theme-home@site.example", "owner");
    await publishEntry(cookie, "post", "seen-in-preview");
  });
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'theme_choices'").run();
    await put("/appearance", firstChoices("satori"));
    await put("/settings/reading", { ...(await readSettings()).reading, sections: SECTIONS, home: OWN_HOME, homeShows: { kind: "mix" } });
  });

  it("keeps the home page as the owner set it, in every theme", async () => {
    for (const theme of ["ma", "iki", "stage", "satori"] as const) {
      expect((await put<{ home: HomeBlock[] }>("/appearance", firstChoices(theme))).home, theme).toEqual(OWN_HOME);
      expect((await readSettings()).reading).toMatchObject({ home: OWN_HOME, homeShows: { kind: "mix" } });
    }
  });

  it("sets out a home page the owner never changed the way each theme does", async () => {
    const { reading } = await readSettings();
    await put("/settings/reading", { ...reading, home: [{ kind: "intro" }, { kind: "latest", section: "/journal", count: 8 }, { kind: "projects", section: "/work" }] });
    const homeIn = async (theme: ThemeName) => (await put<{ home: HomeBlock[] }>("/appearance", firstChoices(theme))).home;
    expect(await homeIn("ma")).toEqual([{ kind: "intro" }, { kind: "projects", section: "/work" }, { kind: "latest", section: "/journal", count: 8 }]);
    expect(await homeIn("night")).toEqual([{ kind: "latest", section: "/journal", count: 8 }, { kind: "projects", section: "/work" }]);
    expect(await homeIn("satori")).toEqual([{ kind: "intro" }, { kind: "latest", section: "/journal", count: 8 }, { kind: "projects", section: "/work" }]);
  });

  it("opens each theme with that theme's default layout in every section", async () => {
    for (const theme of ["minimal", "ma", "gazette", "initial", "night"] as const) {
      await put("/appearance", firstChoices(theme));
      const first = manifestFor(theme).layouts[0]!;
      const options = Object.fromEntries(Object.entries(first.options ?? {}).map(([key, values]) => [key, values[0]]));
      for (const section of (await readAppearance()).sections) expect(section, `${theme} ${section.path}`).toMatchObject({ layout: first.id, layoutOptions: options });
    }
  });

  it("brings back a theme's list layouts and names its other choices when the owner returns to it", async () => {
    const satori = manifestFor("satori");
    const layout = satori.layouts.at(-1)!.id as string;
    await put("/appearance", { accent: satori.accents[1]!, headingFont: satori.fonts.heading.at(-1)! });
    await put("/appearance/layouts", { sections: [{ path: "/journal", layout }] });
    const before = await readAppearance();

    await put("/appearance", firstChoices("journal"));
    const { satori: kept } = (await readAppearance()).themeChoices;
    expect(kept).toMatchObject({ mode: satori.defaultMode, accent: satori.accents[1], headingFont: satori.fonts.heading.at(-1) });

    const { mode, accent, headingFont, bodyFont } = kept!;
    await put("/appearance", { theme: "satori", mode, accent, headingFont, bodyFont });
    expect((await readAppearance()).sections).toEqual(before.sections);
  });

  it("gives a section made since a layout of the theme it returns to", async () => {
    await put("/appearance", firstChoices("journal"));
    const { reading } = await readSettings();
    await put("/settings/reading", { ...reading, sections: [...reading.sections, { ...post, layout: "list", path: "/later", name: "Later" }] });
    await put("/appearance", firstChoices("satori"));
    const offered = manifestFor("satori").layouts.map((item) => item.id as string);
    for (const section of (await readSettings()).reading.sections) expect(offered, section.path).toContain(section.layout);
  });

  it("previews a theme with its own defaults, or with what the owner chose in it", async () => {
    const styles = async () => {
      const page = await (await call("/ctrl/theme-preview/minimal", { cookie })).text();
      const sheets = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]!);
      return (await Promise.all(sheets.map(async (sheet) => (await call(sheet, { cookie })).text()))).join("\n");
    };
    const minimal = manifestFor("minimal");
    const [first, other] = [minimal.accents[0]!, minimal.accents[1]!];
    await settleSite();
    expect(await styles()).toContain(first);

    await put("/appearance", { ...firstChoices("minimal"), accent: other });
    await put("/appearance", firstChoices("satori"));
    await settleSite();
    expect(await styles()).toContain(other);
  });
});
