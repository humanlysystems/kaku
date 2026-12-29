// Minimal in the template format draws what the TypeScript Minimal drew. test/golden/minimal-*.json
// holds every page the TypeScript Minimal rendered for the sample sites in theme-golden-sites.ts,
// captured before it was removed; each page here must match after normalising the whitespace
// between tags, the footer year and the stylesheet's content hash (Minimal's stylesheet has grown
// the share and caption rules since). Since the capture, pages also name their section and tag
// feeds, carry the photo frame classes on <body>, the header search box with its script, loading
// frames around pictures with the image-frames script, and tag counts on tag pages, and project pages have MinimalProjectPortfolio's link back to the projects
// list and links below the text, and the image-frames script keeps a failed picture's shape (a new
// file name), and a home page block leaves out the descriptions its section switches off. Those were added to the capture by a script that applies only those changes.

import { describe, expect, it } from "vitest";
import { renderSite } from "../src/render/site";
import full from "./golden/minimal-full.json";
import plain from "./golden/minimal-plain.json";
import us from "./golden/minimal-us.json";
import { GOLDEN_SITES } from "./theme-golden-sites";

type SampleName = "full" | "plain" | "us";
const GOLDEN: Record<SampleName, Record<string, string>> = { full, plain, us };
const SAMPLE_NAMES: SampleName[] = ["full", "plain", "us"];
const PAGES_ADDED_SINCE = ["/search"];

const normalise = (page: string): string =>
  page
    .replace(/(<html lang="[^"]*") data-theme="[^"]*"/, "$1")
    .replace(/>\s*\n\s*</g, "><")
    .replace(/© \d{4}/g, "© YEAR")
    .replace(/\/_kaku\/site\/[0-9a-f]{20}\.css/g, "/_kaku/site/SHEET.css");

async function pagesOf(name: SampleName): Promise<Record<string, string>> {
  const build = GOLDEN_SITES[name];
  if (!build) throw new Error(`No sample site named ${name}`);
  const site = await renderSite(build(), async () => null);
  const pages: Record<string, string> = {};
  for (const [path, file] of site.files) if (file.contentType.startsWith("text/html")) pages[path] = String(file.body);
  pages["/404"] = String(site.notFound.body);
  return pages;
}

describe("Minimal templates against the TypeScript Minimal", () => {
  for (const name of SAMPLE_NAMES) {
    it(`draws every page of the ${name} sample site the same`, async () => {
      const pages = await pagesOf(name);
      // The search page and the notes list came after the TypeScript Minimal, so they are the pages not in the capture.
      expect(Object.keys(pages).sort()).toEqual([...Object.keys(GOLDEN[name]), ...PAGES_ADDED_SINCE].sort());
      for (const [path, golden] of Object.entries(GOLDEN[name])) expect(normalise(pages[path] ?? ""), `${name} ${path}`).toBe(normalise(golden));
    });
  }
});
