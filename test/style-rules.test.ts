// What an owner's own colours and text settings become in the site's stylesheet (appearance-style mockup).

import { describe, expect, it } from "vitest";
import { type StyleChoices, styleRules, type ThemeStyle } from "../src/render/theme-style";

const STYLE: ThemeStyle = {
  palette: [
    { id: "page", name: "Page background", vars: ["--bg"], light: "#FFFFFF", dark: "#121214" },
    { id: "text", name: "Main text", vars: ["--text"], light: "#1D1D1F", dark: "#F2F2F4" },
    { id: "accent", name: "Accent", vars: ["--accent-text"], light: "#C2410C", dark: "#FB923C" },
    // The same colour as the accent, and still a swatch of its own.
    { id: "mark", name: "Search highlight", vars: ["--mark"], light: "#C2410C", dark: "#5C4A00" },
  ],
  parts: {
    title: { swatch: "text", on: "page", type: { font: "heading", size: [40, 32], weight: 700, line: 1.15, letter: 0, above: 0, below: 12 } },
    links: { swatch: "accent", on: "page" },
    bar: { swatch: "accent" },
  },
};

const rules = (choices: StyleChoices, mode: "light" | "dark" | "auto" = "light") => styleRules(STYLE, choices, mode);

describe("the stylesheet of an owner's own styles", () => {
  it("is empty for a theme nobody changed", () => {
    expect(rules({})).toBe("");
    expect(rules({ light: { palette: {}, parts: {} }, dark: { palette: {}, parts: {} }, type: {} }, "auto")).toBe("");
  });

  it("changes a swatch once, in the variable every linked part reads", () => {
    const css = rules({ light: { palette: { accent: "#6D28D9" }, parts: {} } });
    expect(css).toContain("--accent-text:#6D28D9");
    expect(css).not.toContain(".prose a");
  });

  it("keeps the current menu entry apart when the menu gets a colour", () => {
    const withMenu: ThemeStyle = { ...STYLE, parts: { ...STYLE.parts, menu: { swatch: "text" }, current: { swatch: "accent" } } };
    const inMenu = (parts: NonNullable<StyleChoices["light"]>["parts"]) => styleRules(withMenu, { light: { palette: {}, parts } }, "light");
    expect(inMenu({ menu: { colour: "#111111" } })).toMatch(/\{color:#111111\}\n[^{]*aria-current\][^{]*\{color:var\(--accent-text\)\}/);
    expect(inMenu({ menu: { colour: "#111111" }, current: { colour: "#222222" } })).not.toContain("var(--accent-text)");
  });

  it("underlines links always, or only when pointed at, and says nothing when the theme decides", () => {
    expect(rules({ type: { links: { underline: "always" } } })).toMatch(/\.prose a[^{]*\{text-decoration-line:underline\}/);
    expect(rules({ type: { links: { underline: "hover" } } })).toMatch(/\.prose a[^{]*\{text-decoration-line:none\}\n[^{]*\.prose a:hover[^{]*\{text-decoration-line:underline\}/);
    expect(rules({ type: { links: {} } })).toBe("");
  });

  it("leaves another swatch with the same colour alone", () => {
    expect(rules({ light: { palette: { accent: "#6D28D9" }, parts: {} } })).not.toContain("--mark");
  });

  it("keeps a part with its own colour out of the palette, and gives it back when it is linked again", () => {
    const own = rules({ light: { palette: { accent: "#B45309" }, parts: { links: { colour: "#0F766E" } } } });
    expect(own).toContain("--accent-text:#B45309");
    expect(own).toMatch(/\.prose a[^{]*\{color:#0F766E\}/);
    expect(rules({ light: { palette: { accent: "#B45309" }, parts: {} } })).not.toContain("#0F766E");
  });

  it("links a part to another swatch by its variable, so later changes of that swatch reach it", () => {
    expect(rules({ light: { palette: {}, parts: { links: { swatch: "text" } } } })).toMatch(/\.prose a[^{]*\{color:var\(--text\)\}/);
  });

  it("writes only the colours of the mode the site shows, and both for Automatic", () => {
    const choices: StyleChoices = { light: { palette: { page: "#FEFAE0" }, parts: {} }, dark: { palette: { page: "#101820" }, parts: {} } };
    expect(rules(choices, "light")).not.toContain("#101820");
    expect(rules(choices, "dark")).not.toContain("#FEFAE0");
    const both = rules(choices, "auto");
    expect(both).toMatch(/@media not all and \(prefers-color-scheme: dark\)\{[^@]*#FEFAE0/);
    expect(both).toMatch(/@media \(prefers-color-scheme: dark\)\{[^@]*#101820/);
  });

  it("keeps the shades a theme draws between page and text in step with them", () => {
    expect(rules({ light: { palette: { page: "#101820", text: "#FEFAE0" }, parts: {} } })).toContain("--pressed:color-mix(in srgb,var(--text)");
    expect(rules({ light: { palette: { page: "#101820", text: "#FEFAE0" }, parts: {} } })).toContain("color-scheme:dark");
    expect(rules({ light: { palette: { accent: "#6D28D9" }, parts: {} } })).not.toContain("--pressed");
  });

  it("sets a size in rem and keeps the theme's proportion between desktop and phone", () => {
    const css = rules({ type: { title: { size: 50, weight: 600, line: 1.2, letter: 0.02, above: 8, below: 24, font: "Lora" } } });
    expect(css).toContain("font-size:3.125rem");
    // 32 of 40 on a phone, so 40 of 50.
    expect(css).toMatch(/@media \(max-width: 700px\)\{[^@]*font-size:2\.5rem/);
    for (const rule of ["font-weight:600", "line-height:1.2", "letter-spacing:0.02em", "margin-top:0.5rem", "margin-bottom:1.5rem", 'font-family:"Lora"']) expect(css).toContain(rule);
  });

  it("keeps H3 smaller than H2 when their size changes together", () => {
    const style: ThemeStyle = { ...STYLE, parts: { subheads: { swatch: "text", type: { font: "body", size: [26, 24], smaller: [20, 18], weight: 600, line: 1.25, letter: 0, above: 32, below: 8 } } } };
    const css = styleRules(style, { type: { subheads: { size: 52 } } }, "light");
    expect(css).toMatch(/:is\(\.prose h2,\.prose h3\)\{font-size:3\.25rem\}/);
    expect(css).toMatch(/:is\(\.prose h3\)\{font-size:2\.5rem\}/);
    expect(css).toMatch(/@media \(max-width: 700px\)\{[^@]*:is\(\.prose h3\)\{font-size:2\.25rem\}/);
  });

  it("ignores a swatch or a part the theme does not have", () => {
    expect(rules({ light: { palette: { gone: "#123456" }, parts: { siteName: { colour: "#123456" }, links: { swatch: "gone" } } }, type: { menu: { size: 20 } } })).toBe("");
  });
});
