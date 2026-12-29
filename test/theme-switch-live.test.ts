// Saving a theme under Appearance changes what visitors get: every built-in theme in turn on one
// running site, through the admin's own request, the publish job and the public pages.

import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { MANIFESTS } from "../themes/manifests";
import type { ThemeName } from "../src/db/settings";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

/** A build turns each asset(name) into its own address, or into local(none) when the file is missing, so stylesheets are compared without them. */
const withoutAddresses = (css: string): string => css.replace(/(?:asset|url|local)\([^)]*\)/g, "file()");

async function themeStylesheet(page: string): Promise<string> {
  const links = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((match) => match[1]!);
  return withoutAddresses((await Promise.all(links.map(async (link) => (await call(link)).text()))).join("\n"));
}

/** A theme with its own default colours and fonts. switchTheme in appearance-state.ts sends these when the current ones are not offered. */
function choiceOf(theme: ThemeName) {
  const { defaultMode, accents, fonts } = MANIFESTS[theme];
  return { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] };
}

it("shows visitors each theme an owner switches to", { timeout: 60_000 }, async () => {
  const cookie = await signedInAs("theme-switch@example.com", "owner");
  await publishEntry(cookie, "post", "kept-post");
  await settleSite();

  // Ends on the starting theme, so the switch back is covered too.
  const names = Object.keys(BUNDLED_THEMES) as ThemeName[];
  for (const theme of [...names.filter((name) => name !== "minimal"), "minimal" as ThemeName]) {
    const saved = await call("/ctrl/api/appearance", { method: "PUT", cookie, body: choiceOf(theme) });
    expect(saved.status, theme).toBe(200);
    const { sections } = (await saved.json()) as { sections: { layout: string }[] };
    const offered = MANIFESTS[theme].layouts.map((layout) => layout.id as string);
    for (const { layout } of sections) expect(offered, `${theme} section layout`).toContain(layout);
    await settleSite();

    for (const path of ["/", "/blog", "/kept-post"]) {
      const response = await call(path);
      expect(response.status, `${theme} ${path}`).toBe(200);
      const page = await response.text();
      expect(page, `${theme} ${path}`).toContain("Title kept-post");
      expect((await themeStylesheet(page)).includes(withoutAddresses(BUNDLED_THEMES[theme].css)), `${theme} ${path} uses ${theme}'s stylesheet`).toBe(true);
    }
  }
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status != 'done'").first("n")).toBe(0);
});
