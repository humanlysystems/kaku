// Checks every bundled theme in the template format must pass on the golden sample sites
// (theme-golden-sites.ts): the site renders without errors, every page has exactly one <h1>, every
// picture in the page body sits in a loading frame (class shot, see the image-loading rule), and no
// page or stylesheet loads a font or script from another host. Each theme's own test calls
// checkThemeOnGoldenSites with its name.

import { expect, it } from "vitest";
import type { ThemeName } from "../src/db/settings";
import type { BuildInput } from "../src/render/input";
import { renderSite } from "../src/render/site";
import { settingsInTheme } from "../themes/manifests";
import { GOLDEN_SITES } from "./theme-golden-sites";

/** Tags that never close, so the open-element stack skips them. */
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** Turnstile is Kaku's own form protection, written by Kaku on pages with a form, not by the theme. */
const KAKU_EXTERNAL_SCRIPT = /^https:\/\/challenges\.cloudflare\.com\//;

/** The golden site's settings with the theme switched in, the way Appearance saves a switch. */
function inTheme(input: BuildInput, theme: ThemeName, switched: boolean): BuildInput {
  const settings = switched ? settingsInTheme(input.settings, theme) : { ...input.settings, appearance: { ...input.settings.appearance, theme } };
  return { ...input, settings };
}

/** The <img> tags inside <main> that have no ancestor with the class shot. */
export function unframedPictures(page: string): string[] {
  const unframed: string[] = [];
  const stack: { tag: string; framed: boolean }[] = [];
  let insideMain = false;
  for (const match of page.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    const [whole, closing, rawTag, attributes = ""] = match;
    const tag = rawTag!.toLowerCase();
    if (closing) {
      const index = stack.map((item) => item.tag).lastIndexOf(tag);
      if (index >= 0) stack.length = index;
      if (tag === "main") insideMain = false;
      continue;
    }
    if (tag === "main") insideMain = true;
    if (tag === "img") {
      if (insideMain && !stack.some((item) => item.framed)) unframed.push(whole);
      continue;
    }
    if (VOID_TAGS.has(tag) || attributes.trimEnd().endsWith("/")) continue;
    const classes = /\sclass="([^"]*)"/.exec(attributes)?.[1]?.split(/\s+/) ?? [];
    stack.push({ tag, framed: classes.includes("shot") });
  }
  return unframed;
}

/** Script, stylesheet and font addresses on another host, Kaku's own Turnstile left out. */
export function externalLoads(text: string): string[] {
  const found = [
    ...[...text.matchAll(/<script[^>]*\ssrc="(https?:)?\/\/[^"]*"/g)].map((match) => match[0]),
    ...[...text.matchAll(/<link[^>]*\shref="(https?:)?\/\/[^"]*"[^>]*>/g)].map((match) => match[0]).filter((tag) => /rel="(stylesheet|preload|preconnect)"/.test(tag)),
    ...[...text.matchAll(/url\(\s*["']?(https?:)?\/\/[^)]*\)/g)].map((match) => match[0]),
    ...[...text.matchAll(/@import[^;]*/g)].map((match) => match[0]),
  ];
  return found.filter((item) => !KAKU_EXTERNAL_SCRIPT.test(/"(https?:\/\/[^"]*)"/.exec(item)?.[1] ?? ""));
}

const textOf = (body: string | Uint8Array): string => (typeof body === "string" ? body : new TextDecoder().decode(body));

/** Registers one test per golden sample site, each drawn as saved and as a theme switch saves it. */
export function checkThemeOnGoldenSites(theme: ThemeName): void {
  for (const [sample, build] of Object.entries(GOLDEN_SITES)) {
    for (const switched of [false, true]) {
      it(`draws the ${sample} sample site${switched ? " after a theme switch" : ""}: one <h1> a page, framed pictures, no outside fonts or scripts`, async () => {
        const site = await renderSite(inTheme(build(), theme, switched), async () => null);
        const pages: [string, string][] = [...site.files].filter(([, file]) => file.contentType.startsWith("text/html")).map(([path, file]) => [path, textOf(file.body)]);
        pages.push(["/404", textOf(site.notFound.body)]);
        expect(pages.length).toBeGreaterThan(10);
        for (const [path, page] of pages) {
          expect(page.match(/<h1[\s>]/g)?.length ?? 0, `${theme} ${sample} ${path}: <h1> count`).toBe(1);
          expect(unframedPictures(page), `${theme} ${sample} ${path}: pictures outside a loading frame`).toEqual([]);
          expect(externalLoads(page), `${theme} ${sample} ${path}: outside loads`).toEqual([]);
        }
        for (const [path, file] of site.files) if (path.endsWith(".css")) expect(externalLoads(textOf(file.body)), `${theme} ${path}`).toEqual([]);
      });
    }
  }
}
