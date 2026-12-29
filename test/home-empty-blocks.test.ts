// A home page Latest or Projects block with nothing to list is left out whole, heading included, and
// a Projects block shows its projects with or without posts beside it. The menu is the owner's own
// list, so its links stay as they were chosen.

import { expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import type { ThemeName } from "../src/db/settings";
import { themedGoldenSites } from "./theme-golden-sites";

const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.indexOf("</main>"));

async function home(theme: ThemeName, status: string): Promise<{ projectBlocks: number; menu: string }> {
  const input = themedGoldenSites(theme).full!();
  const projects = input.settings.reading.sections.find((section) => section.type === "project")!;
  input.settings.reading = { ...input.settings.reading, home: [{ kind: "latest", section: "/blog", count: 5 }, { kind: "projects", section: projects.path }] };
  input.menus.header = [{ label: "My work", url: projects.path, children: [] }];
  for (const entry of input.entries) if (entry.type === "project") entry.fields_json = JSON.stringify({ ...(JSON.parse(entry.fields_json) as object), status });
  const page = String((await renderSite(input, async () => null)).files.get("/")!.body);
  const main = mainOf(page);
  return { projectBlocks: main.split(new RegExp(`${projects.name}|href="${projects.path}"|/a-project`)).length - 1, menu: page.replace(main, "") };
}

for (const theme of Object.keys(BUNDLED_THEMES) as ThemeName[]) {
  it(`${theme} shows no Projects block when every project is paused, and keeps the menu link`, async () => {
    const [active, paused] = [await home(theme, "active"), await home(theme, "paused")];
    expect(active.projectBlocks).toBeGreaterThan(0);
    expect(paused.projectBlocks).toBe(0);
    expect(paused.menu).toContain("My work");
  });

  it(`${theme} shows no Latest block while the section has no published post`, async () => {
    const latestOnly = async (withPosts: boolean): Promise<string> => {
      const input = themedGoldenSites(theme).full!();
      input.settings.reading = { ...input.settings.reading, home: [{ kind: "latest", section: "/blog", count: 5 }] };
      if (!withPosts) input.entries = input.entries.filter((entry) => entry.type !== "post");
      return mainOf(String((await renderSite(input, async () => null)).files.get("/")!.body));
    };
    const blog = themedGoldenSites(theme).full!().settings.reading.sections.find((section) => section.path === "/blog")!;
    expect(await latestOnly(true)).toMatch(/<a /);
    const empty = await latestOnly(false);
    expect(empty).not.toContain(`>${blog.name}<`);
    expect(empty).not.toContain('href="/blog');
  });

  it(`${theme} shows the projects of a home page that has only a Projects block`, async () => {
    const input = themedGoldenSites(theme).full!();
    const projects = input.settings.reading.sections.find((section) => section.type === "project")!;
    input.settings.reading = { ...input.settings.reading, home: [{ kind: "projects", section: projects.path }] };
    const project = input.entries.find((entry) => entry.type === "project")!;
    project.fields_json = JSON.stringify({ ...(JSON.parse(project.fields_json) as object), status: "active" });
    expect(mainOf(String((await renderSite(input, async () => null)).files.get("/")!.body))).toContain(project.title);
  });
}
