// The themes built from docs/design/themes: each renders every page of the golden sample
// sites without an error, with exactly one <h1> per page, a loading frame around every content
// picture, nothing loaded from another host, and the shared parts as identical copies.

import { describe, expect, it } from "vitest";
import type { ThemeName } from "../src/db/settings";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { BUNDLED_THEMES } from "../themes/bundled.generated";
import { settingsInTheme } from "../themes/manifests";
import themeParts from "../themes/shared/theme-parts.css?raw";
import minimalPhotos from "../themes/minimal/assets/photos.css?raw";
import minimalViewer from "../themes/minimal/assets/scripts/photo-viewer.js?raw";
import indexViewer from "../themes/index/assets/scripts/photo-viewer.js?raw";
import tackViewer from "../themes/tack/assets/scripts/photo-viewer.js?raw";
import graphiteViewer from "../themes/graphite/assets/scripts/photo-viewer.js?raw";
import squareViewer from "../themes/square/assets/scripts/photo-viewer.js?raw";
import bylineViewer from "../themes/byline/assets/scripts/photo-viewer.js?raw";
import facetViewer from "../themes/facet/assets/scripts/photo-viewer.js?raw";
import duskViewer from "../themes/dusk/assets/scripts/photo-viewer.js?raw";
import deskViewer from "../themes/desk/assets/scripts/photo-viewer.js?raw";
import marginViewer from "../themes/margin/assets/scripts/photo-viewer.js?raw";
import spreadViewer from "../themes/spread/assets/scripts/photo-viewer.js?raw";
import totemViewer from "../themes/totem/assets/scripts/photo-viewer.js?raw";
import paneViewer from "../themes/pane/assets/scripts/photo-viewer.js?raw";
import patchViewer from "../themes/patch/assets/scripts/photo-viewer.js?raw";
import leafViewer from "../themes/leaf/assets/scripts/photo-viewer.js?raw";
import silverViewer from "../themes/silver/assets/scripts/photo-viewer.js?raw";
import postcardViewer from "../themes/postcard/assets/scripts/photo-viewer.js?raw";
import trailViewer from "../themes/trail/assets/scripts/photo-viewer.js?raw";
import folderViewer from "../themes/folder/assets/scripts/photo-viewer.js?raw";
import mountViewer from "../themes/mount/assets/scripts/photo-viewer.js?raw";
import quireViewer from "../themes/quire/assets/scripts/photo-viewer.js?raw";
import arcanaViewer from "../themes/arcana/assets/scripts/photo-viewer.js?raw";
import dashlineViewer from "../themes/dashline/assets/scripts/photo-viewer.js?raw";
import { GOLDEN_SITES } from "./theme-golden-sites";
import { checkPinnedGroupInYearList, checkThemeNotes } from "./theme-notes-checks";
import { checkPinnedPostOnSectionList, checkThemeNotes as checkSharedSetNotes, type ThemeNotesMarkup } from "./theme-notes-sample";

const PHOTO_VIEWERS = { index: indexViewer, tack: tackViewer, graphite: graphiteViewer, square: squareViewer, byline: bylineViewer, facet: facetViewer, dusk: duskViewer, desk: deskViewer, margin: marginViewer, spread: spreadViewer, totem: totemViewer, pane: paneViewer, patch: patchViewer, leaf: leafViewer, silver: silverViewer, postcard: postcardViewer, trail: trailViewer, folder: folderViewer, mount: mountViewer, quire: quireViewer, arcana: arcanaViewer, dashline: dashlineViewer } satisfies Partial<Record<ThemeName, string>>;
const THEMES = Object.keys(PHOTO_VIEWERS) as Array<keyof typeof PHOTO_VIEWERS>;

// A picture is framed when the tag right before it opens an element whose class includes "shot".
// The 56px project icon is a small icon with a fixed size, so it carries no loading frame.
const FRAMED_IMG = /<[a-z]+\b[^>]*\bclass="[^"]*\bshot\b[^"]*"[^>]*>\s*<img\b/g;
const CONTENT_IMG = /<img\b(?![^>]*class="project-icon")/g;
// Kaku's own forms load the Turnstile check from Cloudflare; every other script, font and stylesheet
// comes from the site itself.
const EXTERNAL_LOAD = /fonts\.googleapis|fonts\.gstatic|<script[^>]+src="https?:(?!\/\/challenges\.cloudflare\.com\/)|<link[^>]+href="https?:[^"]*\.(css|woff2?)|url\(["']?https?:/;

function inTheme(build: () => BuildInput, theme: ThemeName): BuildInput {
  const input = build();
  return { ...input, settings: { ...input.settings, ...settingsInTheme(input.settings, theme) } };
}

async function htmlPages(input: BuildInput): Promise<Array<[string, string]>> {
  const site = await renderSite(input, async () => null);
  const pages: Array<[string, string]> = [];
  for (const [path, file] of site.files) if (file.contentType.startsWith("text/html")) pages.push([path, String(file.body)]);
  pages.push(["/404", String(site.notFound.body)]);
  return pages;
}

const mainOf = (page: string): string => page.slice(page.indexOf("<main"), page.lastIndexOf("</main>"));

describe("themes built from the round-three mocks", () => {
  for (const theme of THEMES) {
    describe(theme, () => {
      it("renders every golden page with one h1, framed pictures and no outside fonts or scripts", async () => {
        for (const [sample, build] of Object.entries(GOLDEN_SITES)) {
          const input = inTheme(build, theme);
          expect(input.settings.appearance.theme).toBe(theme);
          for (const [path, page] of await htmlPages(input)) {
            const label = `${theme} ${sample} ${path}`;
            expect(page.match(/<h1\b/g)?.length ?? 0, label).toBe(1);
            const main = mainOf(page);
            expect(main.match(FRAMED_IMG)?.length ?? 0, label).toBe(main.match(CONTENT_IMG)?.length ?? 0);
            expect(page, label).not.toMatch(EXTERNAL_LOAD);
          }
        }
      });

      it("carries the shared parts unchanged and loads nothing from another host in its styles", () => {
        const bundle = BUNDLED_THEMES[theme];
        expect(bundle.manifest.author).toBe("Kaku");
        expect(bundle.css).toContain(themeParts.trim());
        expect(bundle.css).toContain(minimalPhotos.trim());
        expect(bundle.css).not.toMatch(EXTERNAL_LOAD);
        expect(bundle.scripts).toContain("scripts/photo-viewer.js");
        expect(PHOTO_VIEWERS[theme]).toBe(minimalViewer);
      });
    });
  }
});

// Notes drawn by each theme's own notes.html, note.html and home block, not by list.html or post.html.
describe("notes in the themes built on the shared set and their neighbours", () => {
  for (const theme of ["desk", "dusk", "facet", "folder", "leaf", "margin", "byline", "graphite"] as const) checkThemeNotes(theme, { list: '<div class="stack notes-page">', note: '<article class="note-entry">', home: '<section class="home-block home-notes"' });
  checkThemeNotes("index", { list: '<div class="index-page notes-page">', note: '<article class="note-entry">', home: '<section class="index-block home-notes"' });
});

describe("Index year lists", () => {
  checkPinnedGroupInYearList("index");
});

// Notes in the round-three themes that draw them with notes.html, note.html and a Notes home block.
// The shared set's markup is the same in each; Square and Tack write their own around the same classes.
const SHARED_NOTES_MARKUP: ThemeNotesMarkup = { list: 'class="note-cards"', noteNav: 'class="post-nav note-nav" aria-label="More notes"', home: 'class="home-block home-notes"' };
const NOTES_THEMES = ["arcana", "mount", "pane", "patch", "postcard", "quire", "silver", "spread", "square", "tack", "totem", "trail"] as const;

describe("notes in the round-three themes", () => {
  for (const theme of NOTES_THEMES) {
    describe(theme, () => {
      checkSharedSetNotes(theme, SHARED_NOTES_MARKUP);
      checkPinnedPostOnSectionList(theme);
    });
  }

  // Dashline sets notes in the same ruled grid as its posts.
  describe("dashline", () => {
    checkSharedSetNotes("dashline", { list: 'class="cells notes-grid"', noteNav: 'note-nav" aria-label="More notes"', home: 'class="home-block home-notes"' });
    checkPinnedPostOnSectionList("dashline");
  });
});
