// A theme switch sets the home page out the way the new theme declares (its homeDefault), on the site's
// own sections, and keeps the pages the owner placed there.

import { describe, expect, it } from "vitest";
import type { HomeBlock, SettingsGroups, ThemeName } from "../src/db/settings";
import { manifestFor } from "../themes/manifests";
import { call, signedInAs } from "./helpers";

/** What Appearance sends for a theme switch: the theme and its first choices. */
function themeBody(theme: ThemeName) {
  const manifest = manifestFor(theme);
  return { theme, mode: manifest.defaultMode, accent: manifest.accents[0], headingFont: manifest.fonts.heading[0], bodyFont: manifest.fonts.body[0] };
}

const readReading = async (cookie: string) => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.reading;

const post = { type: "post", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
const project = { ...post, type: "project", layout: "cards" };

describe("switching theme", () => {
  it("sets the home page out in the new theme's order, on the site's own sections", async () => {
    const cookie = await signedInAs("theme-home@site.example", "owner");
    const reading = await readReading(cookie);
    const ownHome: HomeBlock[] = [{ kind: "latest", section: "/journal", count: 8 }, { kind: "intro" }, { kind: "page", entryId: "kept-page" }];
    const sections = [{ ...post, path: "/journal", name: "Journal" }, { ...project, path: "/work", name: "Work" }];
    const put = await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...reading, sections, home: ownHome } });
    expect(put.status, await put.clone().text()).toBe(200);

    const switchTo = async (theme: ThemeName) => {
      const saved = await call("/ctrl/api/appearance", { method: "PUT", cookie, body: themeBody(theme) });
      expect(saved.status).toBe(200);
      return ((await saved.json()) as { home: HomeBlock[] }).home;
    };

    // Ma: intro, projects, latest. The journal keeps the 8 posts its owner chose; the page stays last.
    const ma = [{ kind: "intro" }, { kind: "projects", section: "/work" }, { kind: "latest", section: "/journal", count: 8 }, { kind: "page", entryId: "kept-page" }];
    expect(await switchTo("ma")).toEqual(ma);
    expect((await readReading(cookie)).home).toEqual(ma);
    // Iki: the latest posts, then the intro.
    expect(await switchTo("iki")).toEqual([{ kind: "latest", section: "/journal", count: 8 }, { kind: "intro" }, { kind: "page", entryId: "kept-page" }]);
  });

  it("leaves out a block the site has no section for, and keeps the order when the theme stays", async () => {
    const cookie = await signedInAs("theme-home-2@site.example", "owner");
    const reading = await readReading(cookie);
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...reading, sections: [{ ...post, path: "/jottings", name: "Jottings" }], home: [{ kind: "intro" }] } })).status).toBe(200);
    expect((await (await call("/ctrl/api/appearance", { method: "PUT", cookie, body: themeBody("night") })).json()) as { home: HomeBlock[] }).toMatchObject({ home: [{ kind: "latest", section: "/jottings", count: 5 }] });
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie, body: { ...(await readReading(cookie)), home: [{ kind: "intro" }] } })).status).toBe(200);
    expect((await (await call("/ctrl/api/appearance", { method: "PUT", cookie, body: { accent: "#F97362" } })).json()) as { home: HomeBlock[] }).toMatchObject({ home: [{ kind: "intro" }] });
  });
});
