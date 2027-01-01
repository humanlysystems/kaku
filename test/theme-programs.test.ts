import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { THEME_NAMES } from "../src/db/settings";
import { assetPath, themeCss } from "../src/render/site";
import { templateFileFor, type ThemeBundle } from "../src/theme-format/compile";
import { TEMPLATE_NAMES } from "../src/theme-format/schema";
import type { TemplateNode } from "../src/theme-format/types";
import { bundledPaths, bundledStyle } from "../themes";
import { BUNDLED_THEMES } from "../themes/bundled.generated";

// A missing partial is silently empty at runtime. Compare every compiled
// dependency, including nested ones in branches the example site never visits.
function runtime(value: unknown) {
  return JSON.stringify(value, (key, item) => key === "at" ? undefined : item);
}

for (const name of THEME_NAMES) {
  it(name + " supplies every template fallback, partial and immutable stylesheet", async () => {
    const full = BUNDLED_THEMES[name];
    const style = await bundledStyle(name, false);
    const paths = bundledPaths(style)!;
    expect(style.css).toBe("");
    const css = await (await env.ASSETS.fetch("https://assets.invalid" + paths.source)).text();
    expect(css).toBe(themeCss(name, full, new Map(Object.entries(paths.assets))));
    expect(await assetPath("theme.css", new TextEncoder().encode(css))).toBe(paths.stylesheet);
    for (const view of TEMPLATE_NAMES) {
      if (view === "base") continue;
      const part = await (await env.ASSETS.fetch("https://assets.invalid/_kaku/compiled/" + name + "/" + view + ".json"))
        .json<Pick<ThemeBundle, "templates" | "partials">>();
      const used = new Set<string>();
      function visit(nodes: TemplateNode[]) {
        for (const node of nodes) {
          if (node.type === "partial" && !node.name.startsWith("kaku/") && !used.has(node.name)) {
            used.add(node.name);
            const reference = full.partials[node.name]!;
            expect(runtime(part.partials[node.name])).toBe(runtime(reference));
            visit(reference.nodes);
          }
          if (node.type === "if" || node.type === "each") {
            visit(node.type === "if" ? node.then : node.body);
            visit(node.otherwise);
          }
        }
      }
      for (const key of ["base", "not-found", view] as const) {
        const reference = templateFileFor(full.templates, key);
        expect(runtime(templateFileFor(part.templates, key))).toBe(runtime(reference));
        visit(reference.nodes);
      }
      expect(Object.keys(part.partials).sort()).toEqual([...used].sort());
    }
  });
}
