// Every built-in theme shows a project's year, kind, client, role and photos on the project's page,
// as the project editor says, and draws no empty details or photos for a project that has none.

import { describe, expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import type { ThemeName } from "../src/db/settings";
import { themedGoldenSites } from "./theme-golden-sites";

const DETAILS = { year: "2019", kind: "Shelving <oak>", client: "Corner Bakery", role: "Design and making" };
const PHOTO = { src: "/media/bench.webp", alt: "The bench", caption: "First fitting" };

async function projectPage(theme: ThemeName, extra: Record<string, unknown>): Promise<string> {
  const input = themedGoldenSites(theme).full!();
  const project = input.entries.find((entry) => entry.entryId === "pr1");
  if (!project) throw new Error("The sample site has no project pr1");
  project.fields_json = JSON.stringify({ line: "A stool", status: "active", ownPage: true, ...extra });
  const file = (await renderSite(input, async () => null)).files.get(project.path);
  if (!file) throw new Error(`No page at ${project.path}`);
  return String(file.body);
}

/** The page's <main>, so words in the header, footer or <head> never count. */
const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

describe("a project's details and photos in every built-in theme", () => {
  for (const theme of Object.keys(BUNDLED_THEMES) as ThemeName[]) {
    it(`${theme} shows them, and nothing in their place when there are none`, async () => {
      const full = mainOf(await projectPage(theme, { ...DETAILS, gallery: { layout: "grid", images: [PHOTO] } }));
      for (const value of ["2019", "Shelving &lt;oak&gt;", "Corner Bakery", "Design and making", "First fitting"]) expect(full, value).toContain(value);
      expect(full).not.toContain("Shelving <oak>");
      expect(full).toContain('aria-label="Photos, 1"');
      expect(full).toContain('src="/media/bench.webp"');

      const bare = mainOf(await projectPage(theme, {}));
      for (const label of ["Client", "Role", "Photos, ", "project-photos", "project-details"]) expect(bare, label).not.toContain(label);

      const some = mainOf(await projectPage(theme, { client: "Corner Bakery" }));
      expect(some).toContain("Corner Bakery");
      expect(some).not.toContain(">Role<");
    });
  }
});
