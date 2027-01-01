// Every theme, in one copy, switched the way Appearance switches it: each page of the sample site opens,
// and the home page comes in the order the theme declares.

import { env } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { manifestFor } from "../../themes/manifests";
import { THEME_NAMES } from "../../src/db/settings";

import { call, ORIGIN, start, visit } from "./start";

/** What marks each home block on the page: the intro's text, the newest journal post, the first project. */
const MARKS: Record<string, string> = { intro: "I write about slow mornings", latest: "Notes on slow mornings", projects: "Field Chair" };
const PAGES = ["/", "/journal", "/essays", "/work", "/notes-on-slow-mornings", "/about", "/now", "/contact"];

describe("every theme in the playground", () => {
  it("opens every page and sets the home page out in the theme's order", async () => {
    const cookie = await start("203.0.113.40");
    const copy = env.COPIES.getByName(cookie.split("=")[1]!.split(".")[0]!);
    const get = (path: string) => call(path, { headers: { ...visit, Cookie: cookie } });
    const report: string[] = [];
    for (const theme of THEME_NAMES) {
      const manifest = manifestFor(theme);
      const switched = await call("/ctrl/api/appearance", {
        method: "PUT",
        headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ theme, mode: manifest.defaultMode, accent: manifest.accents[0], headingFont: manifest.fonts.heading[0], bodyFont: manifest.fonts.body[0] }),
      });
      expect(switched.status, theme).toBe(200);
      await runDurableObjectAlarm(copy);
      for (const path of PAGES) expect((await get(path)).status, `${theme} ${path}`).toBe(200);
      // A project's own page, at whatever address the theme's Work list links it.
      const projectPath = /href="(\/[^"]*field-chair[^"]*)"/.exec(await (await get("/work")).text())?.[1];
      expect(projectPath, `${theme} links Field Chair`).toBeDefined();
      expect((await get(projectPath!)).status, `${theme} ${projectPath}`).toBe(200);
      const home = await (await get("/")).text();
      expect(home).toContain(`data-theme="${theme}"`);
      const blocks = manifest.homeDefault.map((entry) => entry.split(":")[0]!);
      const positions = blocks.map((kind) => home.indexOf(MARKS[kind]!));
      report.push(`${theme}: ${blocks.map((kind, index) => `${kind}@${positions[index]}`).join(" ")}`);
      for (const [index, position] of positions.entries()) expect(position, `${theme} shows ${blocks[index]}`).toBeGreaterThan(-1);
      expect([...positions].sort((a, b) => a - b), `${theme} home order`).toEqual(positions);
    }
    console.log(report.join("\n"));
  }, 60_000);
});
