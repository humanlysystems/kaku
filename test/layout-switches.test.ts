// The detail switches under Appearance › Layouts, in every built-in theme and each of its layouts. Off, a
// switch hides what it names on the section's list page and its home page block. Each switch the screen
// offers changes one of those pages, and each detail a layout says it hides (theme.json) really never shows.

import { expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import { LAYOUT_DETAILS } from "../src/render/types";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import type { ThemeName } from "../src/db/settings";
import { themedGoldenSites } from "./theme-golden-sites";

const SWITCHES = { showCovers: /<img[^>]+\/media\//, showExcerpts: /The excerpt of a post|The line of a project/, showDates: /datetime="\d|>Active\b/ } as const;
type Switch = keyof typeof SWITCHES;

/** Entries with every detail, or without the one named: some layouts draw a detail only in place of another. */
const SAMPLES = ["complete", "no text", "no picture"] as const;

async function listAndHome(theme: ThemeName, type: "post" | "project", layout: string, off: Switch | null, sample: (typeof SAMPLES)[number] = "complete"): Promise<string[]> {
  const input = themedGoldenSites(theme).full!();
  const path = type === "post" ? "/blog" : "/work";
  const sections = input.settings.reading.sections.map((section) => (section.path === path ? { ...section, layout, showCovers: true, showExcerpts: true, showDates: true, ...(off ? { [off]: false } : {}) } : section));
  input.settings.reading = { ...input.settings.reading, sections, home: [type === "post" ? { kind: "latest", section: path, count: 5 } : { kind: "projects", section: path }] };
  for (const entry of input.entries) {
    if (entry.section !== path) continue;
    if (type === "post") entry.excerpt = sample === "no text" ? "" : "The excerpt of a post";
    else entry.fields_json = JSON.stringify({ ...(JSON.parse(entry.fields_json) as object), status: "active", line: sample === "no text" ? "" : "The line of a project", ...(sample === "no picture" ? { iconMediaId: null, iconUrl: "" } : {}) });
    if (sample === "no picture") entry.cover_media_id = null;
  }
  const { files } = await renderSite(input, async () => null);
  return [path, "/"].map((address) => {
    const page = String(files.get(address)!.body);
    return page.slice(page.indexOf("<main"), page.indexOf("</main>"));
  });
}

for (const theme of Object.keys(BUNDLED_THEMES) as ThemeName[]) {
  it(`${theme} leaves out each detail the owner switches off`, async () => {
    for (const { id: layout } of BUNDLED_THEMES[theme].manifest.layouts) {
      for (const type of ["post", "project"] as const) {
        for (const off of Object.keys(SWITCHES) as Switch[]) {
          for (const main of await listAndHome(theme, type, layout, off)) expect(main, `${type} list in ${layout} with ${off} off`).not.toMatch(SWITCHES[off]);
        }
      }
    }
  });
}

const DETAIL_OF = { showCovers: "covers", showExcerpts: "excerpts", showDates: "dates" } as const;

for (const theme of Object.keys(BUNDLED_THEMES) as ThemeName[]) {
  it(`${theme} offers a switch for each detail it draws, and for no other`, async () => {
    for (const { id, hides } of BUNDLED_THEMES[theme].manifest.layouts) {
      for (const type of ["post", "project"] as const) {
        const working = new Set<string>();
        for (const sample of SAMPLES) {
          const on = await listAndHome(theme, type, id, null, sample);
          for (const off of Object.keys(SWITCHES) as Switch[]) {
            const without = await listAndHome(theme, type, id, off, sample);
            if (on.some((page, index) => page !== without[index])) working.add(DETAIL_OF[off]);
          }
        }
        const offered = LAYOUT_DETAILS.filter((detail) => !hides?.[type]?.includes(detail));
        expect(offered, `${id}, ${type}`).toEqual(LAYOUT_DETAILS.filter((detail) => working.has(detail)));
      }
    }
  });
}
