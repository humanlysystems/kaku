// An owner's own colours and type, from the save to the stylesheet a visitor gets (Appearance › Style).

import { beforeAll, describe, expect, it } from "vitest";
import type { Section, SettingsGroups } from "../src/db/settings";
import { randomId } from "../src/lib/crypto";
import { readManifest } from "../src/theme-format/manifest";
import { MANIFESTS } from "../themes/manifests";
import arcana from "../themes/arcana/theme.json";
import minimal from "../themes/minimal/theme.json";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";

type Appearance = SettingsGroups["appearance"];
let cookie = "";
const read = async () => (await (await call("/ctrl/api/appearance", { cookie })).json()) as { appearance: Appearance; sections: Section[]; themeChoices: Record<string, { styles?: Appearance["styles"] }> };
const put = (body: object) => call("/ctrl/api/appearance", { method: "PUT", cookie, body });
/** Saves a change to the stored appearance; `styles: undefined` leaves the styles out, as a reset does. */
const save = async (change: Partial<Appearance>): Promise<Appearance> => {
  const answer = await put({ ...(await read()).appearance, styles: null, ...change });
  expect(answer.status, await answer.clone().text()).toBe(200);
  return ((await answer.json()) as { appearance: Appearance }).appearance;
};
const refused = async (styles: unknown): Promise<string> => {
  const answer = await put({ ...(await read()).appearance, styles });
  expect(answer.status).toBe(400);
  return ((await answer.json()) as { message: string }).message;
};
const inTheme = (theme: keyof typeof MANIFESTS): Partial<Appearance> => {
  const { defaultMode, accents, fonts } = MANIFESTS[theme];
  return { theme, mode: defaultMode, accent: accents[0]!, headingFont: fonts.heading[0]!, bodyFont: fonts.body[0]! };
};
const sheetsOf = async (path = "/") => {
  const html = await (await call(path)).text();
  return Promise.all([...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(async ([, address]) => (await call(address!)).text()));
};
/** The settings stylesheet of the public site, once the last save is live. */
const publicStyles = async () => {
  await settleSite();
  return (await sheetsOf()).at(-1)!;
};

describe("an owner's own styles", () => {
  beforeAll(async () => {
    cookie = await signedInAs("own-styles@site.example", "owner");
    await publishEntry(cookie, "post", "own-styles-post");
    await settleSite();
  });

  it("keeps when links are underlined, and refuses anything else for them", async () => {
    await save({ ...inTheme("minimal"), mode: "light", styles: { type: { links: { underline: "hover" } } } });
    expect(await publicStyles()).toContain("text-decoration-line:none");
    expect(await refused({ type: { links: { underline: "never" } } })).toContain("always, hover");
    // A size is no setting of links, so it is left out.
    expect((await save({ styles: { type: { links: { size: 40 } } } })).styles).toBeUndefined();
  });

  it("follows the example: one accent for all, links on their own, then linked again", async () => {
    await save({ ...inTheme("minimal"), mode: "light", styles: { light: { palette: { accent: "#6D28D9" }, parts: {} } } });
    expect(await publicStyles()).toContain("--accent-text:#6D28D9");

    await save({ styles: { light: { palette: { accent: "#B45309" }, parts: { links: { colour: "#0F766E" } } } } });
    const apart = await publicStyles();
    expect(apart).toContain("--accent-text:#B45309");
    expect(apart).toMatch(/\.prose a[^{]*\{color:#0F766E\}/);

    await save({ styles: { light: { palette: { accent: "#B45309" }, parts: { links: { swatch: "accent" } } } } });
    // Another theme and back: the link is kept as a link, not as the colour it had.
    await save(inTheme("dashline"));
    const kept = (await read()).themeChoices.minimal!.styles;
    expect(kept).toEqual({ light: { palette: { accent: "#B45309" }, parts: { links: { swatch: "accent" } } } });
    expect(await publicStyles()).not.toContain("#B45309");
    await save({ ...inTheme("minimal"), mode: "light", styles: { light: { ...kept!.light!, palette: { accent: "#7C2D12" } } } });
    const again = await publicStyles();
    expect(again).toContain("--accent-text:#7C2D12");
    expect(again).toMatch(/\.prose a[^{]*\{color:var\(--accent-text\)\}/);
  });

  it("stores and writes nothing for a theme as its author made it", async () => {
    const saved = await save({ ...inTheme("minimal"), styles: { light: { palette: {}, parts: {} }, type: { title: {} } } });
    expect(saved).not.toHaveProperty("styles");
    expect(await publicStyles()).not.toContain(":root:root");
  });

  it("refuses what the theme does not have and what is not a colour, a font or a number in range", async () => {
    await save(inTheme("minimal"));
    expect(await refused({ light: { palette: { gone: "#123456" } } })).toContain('no swatch called "gone"');
    expect(await refused({ light: { palette: { accent: "red;}body{display:none" } } })).toContain("written like #C2410C");
    expect(await refused({ light: { parts: { nothing: { colour: "#123456" } } } })).toContain('no part called "nothing"');
    expect(await refused({ light: { parts: { constructor: { colour: "#123456" } } } })).toContain("no part called");
    expect(await refused({ type: { title: { size: 9000 } } })).toContain("from 8 to 200");
    expect(await refused({ type: { title: { size: "40px" } } })).toContain("from 8 to 200");
    expect(await refused({ type: { title: { weight: 450 } } })).toContain("The weight of");
    expect(await refused({ type: { title: { font: 'Evil"; } body { color: red' } } })).toContain("Choose a font from the list");
    await save(inTheme("arcana"));
    expect(await refused({ dark: { palette: { accent: "#123456" } } })).toContain("no dark colours");
  });

  it("serves a font that ships with another theme, for one part only", async () => {
    await save({ ...inTheme("minimal"), styles: { type: { title: { font: "Gluten", size: 48, weight: 700 } } } });
    const css = await publicStyles();
    const address = /@font-face\{font-family:"Gluten";src:url\("([^"]+)"\)/.exec(css)?.[1];
    expect(address).toMatch(/^\/_kaku\/site\//);
    const file = await call(address!);
    expect([file.status, file.headers.get("Content-Type")]).toEqual([200, "font/woff2"]);
    expect(css).toContain('font-family:"Gluten"');
    // The theme's own fonts come with its stylesheet, and no other family is added.
    expect(css.match(/@font-face/g)).toHaveLength(1);
  });

  it("shows an unsaved colour in the preview and nowhere else", async () => {
    await save(inTheme("minimal"));
    const { appearance, sections } = await read();
    const draft = randomId();
    const kept = await call(`/ctrl/api/appearance/preview/${draft}`, { method: "PUT", cookie, body: { appearance: { ...appearance, styles: { dark: { palette: { page: "#101820" }, parts: {} } } }, sections, menus: { header: [], footer: [] } } });
    const { revision } = (await kept.json()) as { revision: number };
    const html = await (await call(`/ctrl/theme-preview/minimal@${draft}.${revision}`, { cookie })).text();
    const address = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].at(-1)![1]!;
    expect(await (await call(address, { cookie })).text()).toMatch(/@media \(prefers-color-scheme: dark\)\{[^@]*#101820/);
    expect(await publicStyles()).not.toContain("#101820");
  });
});

describe("theme.json's style", () => {
  const problems = (style: unknown, theme: object = minimal) => readManifest(JSON.stringify({ ...theme, style })).errors.map((error) => error.message).join("\n");

  it("is there and valid for every bundled theme", () => {
    for (const [name, manifest] of Object.entries(MANIFESTS)) {
      expect(readManifest(JSON.stringify(manifest)).errors, name).toEqual([]);
      const ids = manifest.style!.palette.map(({ id }) => id);
      expect(ids, name).toContain("accent");
      // Two swatches that set one variable would undo each other.
      const variables = manifest.style!.palette.flatMap(({ vars }) => vars);
      expect(new Set(variables).size, name).toBe(variables.length);
    }
  });

  it("can be left out", () => expect(problems(undefined)).toBe(""));

  it("keeps the table, the links and the reading surface of Arcana apart", () => {
    const vars = Object.fromEntries(arcana.style.palette.map(({ id, vars }) => [id, vars]));
    expect(vars).toMatchObject({ accent: ["--table"], link: ["--link"], card: ["--cream"], body: ["--reading-ink"] });
  });

  it("names the field that is wrong", () => {
    const swatch = { id: "accent", name: "Accent", vars: ["--accent-text"], light: "#C2410C", dark: "#FB923C" };
    expect(problems({ palette: [{ ...swatch, vars: ["--a;}body{"] }], parts: {} })).toContain("style.palette[0].vars");
    expect(problems({ palette: [{ ...swatch, dark: undefined }], parts: {} })).toContain("needs its dark colour");
    expect(problems({ palette: [swatch, swatch], parts: {} })).toContain("must not use an id twice");
    expect(problems({ palette: [swatch], parts: { links: { swatch: "ink" } } })).toContain("style.parts.links.swatch");
    expect(problems({ palette: [swatch], parts: { sidebar: { swatch: "accent" } } })).toContain("is not a part Kaku knows");
  });
});
