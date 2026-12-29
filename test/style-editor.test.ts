// The Style tab without its elements: what one change does to the draft, reading a Coolors link and
// copying styles. The draft is the admin's own store and its saves go to the real API.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { apiConfig } from "#admin/api";
import { AppearanceStore } from "#admin/components/appearance-state";
import { themeByName, THEMES } from "#admin/components/appearance-themes";
import { copyStyles, donorOf, leftBehind } from "#admin/components/style-copy";
import { StyleEditor } from "#admin/components/style-editor";
import { EXAMPLE_LINK, paletteFrom, readLink, suggestRoles } from "#admin/components/style-import";
import { call, settleSite, signedInAs } from "./helpers";

const EXAMPLE = ["#606C38", "#283618", "#FEFAE0", "#DDA15E", "#BC6C25"];
const imported = (colours: string[]) => colours.map((hex, at) => ({ id: `c${at}`, hex }));

let store: AppearanceStore;
let editor: StyleEditor;
const reopen = async () => {
  store = await AppearanceStore.load();
  editor = new StyleEditor(store);
};
const inTheme = (name: string) => {
  store.switchTheme(name);
  editor = new StyleEditor(store);
};

beforeAll(async () => {
  const cookie = await signedInAs("style-editor@site.example", "owner");
  apiConfig.base = "/ctrl/api";
  vi.stubGlobal("fetch", (path: string, init: { method: string; body?: string }) => call(path, { method: init.method, cookie, ...(init.body ? { body: JSON.parse(init.body) as unknown } : {}) }));
});
beforeEach(async () => {
  await reopen();
  inTheme("minimal");
});

describe("changing colours", () => {
  it("follows the example through a save, a reload and another theme", async () => {
    editor.change(() => editor.setSwatch("accent", "#6D28D9"));
    expect([editor.sourceOf("links").hex, editor.colourOf("accent")]).toEqual(["#6D28D9", "#6D28D9"]);
    editor.change(() => editor.setPart("links", "#0F766E"));
    editor.change(() => editor.setSwatch("accent", "#B45309"));
    expect([editor.sourceOf("links").hex, editor.colourOf("accent")]).toEqual(["#0F766E", "#B45309"]);
    editor.change(() => editor.followSwatch("links"));
    expect(editor.sourceOf("links")).toMatchObject({ hex: "#B45309", swatch: "accent" });
    await store.save();
    expect(store.dirty()).toBe(false);
    await reopen();
    inTheme("night");
    expect(store.appearance.styles).toBeUndefined();
    inTheme("minimal");
    expect(store.dirty()).toBe(false);
    editor.change(() => editor.setSwatch("accent", "#7C2D12"));
    expect(editor.sourceOf("links").hex).toBe("#7C2D12");
    editor.change(() => editor.resetAll());
    await store.save();
    expect(store.appearance.styles).toBeUndefined();
  });

  it("lets H2, H3 and links that are pointed at follow their group until they get their own", () => {
    editor.change(() => editor.setPart("subheads", "#0F766E"));
    expect(editor.sourceOf("h3")).toMatchObject({ hex: "#0F766E", follows: "subheads", label: "Same as Subheadings, H2 and H3" });
    editor.change(() => editor.setPart("h3", "#B45309"));
    editor.change(() => editor.setPart("subheads", "#111111"));
    expect([editor.sourceOf("h2").hex, editor.sourceOf("h3").hex]).toEqual(["#111111", "#B45309"]);
    // Linked to the swatch the theme gives it, on purpose, it leaves its group.
    editor.change(() => editor.followSwatch("h3", "text"));
    expect(editor.sourceOf("h3")).toMatchObject({ hex: editor.colourOf("text"), swatch: "text" });
    editor.change(() => editor.followPart("h3"));
    expect(editor.sourceOf("h3").hex).toBe("#111111");
    editor.change(() => editor.setPart("links", "#6D28D9"));
    expect([editor.sourceOf("linkHover").hex, editor.sourceOf("visited").hex]).toEqual(["#6D28D9", "#6D28D9"]);
  });

  it("shows the size a heading has inside its group, H3 in proportion", () => {
    const drawn = [editor.drawnTypeOf("h2").size[0], editor.drawnTypeOf("h3").size[0]];
    editor.change(() => editor.setType("subheads", "size", drawn[0]! * 2));
    expect([editor.drawnTypeOf("h2").size[0], editor.drawnTypeOf("h3").size[0]]).toEqual([drawn[0]! * 2, drawn[1]! * 2]);
  });

  it("warns once about a hard to read colour, not again for the parts that follow it", () => {
    editor.change(() => editor.setPart("links", "#FAFAFA"));
    expect(editor.hardToRead().map(({ part }) => part.id)).toEqual(["links"]);
  });

  it("warns about an outline that is hard to see, and a button that hides its text while pointed at", () => {
    editor.change(() => editor.setPart("focus", "#F2F2F2"));
    editor.change(() => editor.setPart("fillHover", "#FAFAFA"));
    expect(editor.hardToRead().map(({ part, needs, ground }) => [part.id, needs, ground])).toEqual([["focus", 3, editor.colourOf("page")], ["fillHover", 4.5, editor.colourOf("buttonText")]]);
    // Grey this dark is too pale for text and enough for an outline.
    editor.change(() => editor.setPart("focus", "#8A8A8A"));
    expect(editor.hardToRead().map(({ part }) => part.id)).toEqual(["fillHover"]);
  });

  it("undoes one drag in one step, and redoes it", () => {
    const original = editor.colourOf("accent");
    editor.begin();
    for (const hex of ["#111111", "#222222", "#333333"]) editor.setSwatch("accent", hex);
    editor.undo();
    expect([editor.colourOf("accent"), editor.canUndo, store.dirty()]).toEqual([original, false, false]);
    editor.redo();
    expect(editor.colourOf("accent")).toBe("#333333");
  });

  it("keeps fonts and sizes when the colours go back to the original", () => {
    editor.change(() => editor.setSwatch("page", "#FAFAFA"));
    editor.change(() => editor.setType("title", "size", 50));
    editor.change(() => editor.resetColours());
    expect(store.appearance.styles).toEqual({ type: { title: { size: 50 } } });
    expect(editor.changedColours).toBe(0);
  });

  it("changes one of the two palettes at a time", () => {
    const dark = () => {
      editor.editing = "dark";
      const hex = editor.colourOf("page");
      editor.editing = "light";
      return hex;
    };
    const before = dark();
    store.appearance.mode = "auto";
    editor.change(() => editor.setSwatch("page", "#FFF7ED"));
    expect(dark()).toBe(before);
  });

  it("names a text it made hard to read, and none in the theme as it comes", () => {
    expect(editor.hardToRead()).toEqual([]);
    editor.change(() => editor.setSwatch("accent", "#FFB38A"));
    expect(editor.hardToRead().map(({ part }) => part.id)).toContain("links");
  });
});

describe("a Coolors link", () => {
  it("gives the five colours of the example in their order", () => {
    expect(readLink(EXAMPLE_LINK)).toEqual({ colours: EXAMPLE });
  });

  it.each([
    "coolors.co/606c38-283618-fefae0-dda15e-bc6c25",
    "https://www.coolors.co/606C38-283618-FEFAE0-dda15e-bc6c25/",
    "  https://coolors.co/palette/606c38-283618-fefae0-dda15e-bc6c25  ",
    "https://coolors.co/606c38-283618-fefae0-dda15e-bc6c25?utm_source=share&x=1#top",
  ])("reads %s", (link) => expect(readLink(link)).toEqual({ colours: EXAMPLE }));

  it("keeps a colour that is there twice", () => expect(readLink("coolors.co/606c38-606c38")).toEqual({ colours: ["#606C38", "#606C38"] }));

  it.each([
    "",
    "https://coolors.co/",
    "https://coolors.co/606c38-28361",
    "https://coolors.co/606c38-28361z",
    "https://coolors.co/606c38--283618",
    "https://coolors.co/606c38-283618/extra",
    "http://coolors.co/606c38-283618",
    "https://coolors.co.example.com/606c38-283618",
    "https://evilcoolors.co/606c38-283618",
    "https://coolors.co@example.com/606c38-283618",
    "https://user@coolors.co/606c38-283618",
    "https://coolors.co:8443/606c38-283618",
    "javascript:alert(1)",
    `https://coolors.co/${Array(21).fill("606c38").join("-")}`,
  ])("refuses %s", (link) => expect(readLink(link)).toHaveProperty("error"));
});

describe("a suggestion for imported colours", () => {
  it("puts the pale one behind the dark one, and leaves no text hard to read", () => {
    const roles = suggestRoles(editor, imported(EXAMPLE));
    expect(roles).toMatchObject({ page: "c2", text: "c1", accent: "c0" });
    editor.change(() => editor.setPalette(paletteFrom(Object.keys(roles), roles, imported(EXAMPLE)), false));
    expect(editor.hardToRead()).toEqual([]);
  });

  it("leaves every theme easy to read, with light, dark and vivid colours", () => {
    const palettes = [EXAMPLE, ["#FFCDB2", "#FFB4A2", "#E5989B", "#B5838D", "#6D6875"], ["#000814", "#001D3D", "#003566", "#FFC300", "#FFD60A"], ["#FF0000", "#00FF00", "#0000FF"]];
    const hard = THEMES.flatMap(({ name, modes }) => {
      inTheme(name);
      return modes.flatMap((mode) =>
        palettes.flatMap((palette) => {
          store.appearance.mode = mode;
          const roles = suggestRoles(editor, imported(palette));
          const before = editor.snapshot();
          editor.setPalette(paletteFrom(Object.keys(roles), roles, imported(palette)), false);
          const found = editor.hardToRead().map(({ part, ratio }) => `${name} ${mode} ${palette[0]}: ${part.id} ${ratio.toFixed(1)}`);
          editor.restore(before);
          return found;
        }),
      );
    });
    expect(hard).toEqual([]);
  });

  it("keeps the theme's colours when none of the imported ones reads well", () => {
    expect(suggestRoles(editor, imported(["#FFFF00"]))).not.toHaveProperty("text");
  });

  it("links the swatches that take one colour, and the server keeps the link", async () => {
    const swatches = imported(EXAMPLE);
    editor.change(() => editor.setPalette(paletteFrom(["text", "button"], { text: "c1", button: "c1" }, swatches), false));
    expect(editor.followedBy("button")).toBe("text");
    await store.save();
    await reopen();
    editor.change(() => editor.setSwatch("text", "#101820"));
    expect(editor.colourOf("button")).toBe("#101820");
    // A second import that links the leader to a third swatch takes the follower along.
    editor.change(() => editor.setPalette(paletteFrom(["accent", "text"], { accent: "c0", text: "c0" }, swatches), false));
    expect([editor.colourOf("button"), editor.followedBy("button")]).toEqual(["#606C38", "accent"]);
    await store.save();
    editor.change(() => editor.resetAll());
    await store.save();
  });
});

describe("copying styles", () => {
  it("copies by name and mode, says what stays behind and leaves the other theme alone", () => {
    inTheme("night");
    editor.setSwatch("accent", "#22D3EE");
    const night = structuredClone(store.appearance.styles);
    inTheme("minimal");
    const donor = donorOf(themeByName("night"), store);
    const light = editor.colourOf("page");
    copyStyles(editor, donor, { colours: true, type: false, spacing: false });
    expect(editor.colourOf("page")).toBe(light);
    editor.editing = "dark";
    store.appearance.mode = "auto";
    expect(editor.colourOf("accent")).toBe("#22D3EE");
    expect(store.appearance.styles).not.toHaveProperty("type");
    expect(leftBehind(editor, donor, { colours: true, type: false, spacing: false })[0]).toBe("Light colours: Night is dark only, so Minimal keeps its light palette");
    editor.setSwatch("accent", "#FF0000");
    inTheme("night");
    expect(store.appearance.styles).toEqual(night);
  });

  it("copies fonts and spacing only where asked", () => {
    const { headingFont } = store.appearance;
    const donor = donorOf(themeByName("night"), store);
    copyStyles(editor, donor, { colours: false, type: false, spacing: true });
    expect(store.appearance.headingFont).toBe(headingFont);
    copyStyles(editor, donor, { colours: false, type: true, spacing: false });
    expect(editor.fontOf("title")).toBe("Playfair Display");
    expect(editor.changedColours).toBe(0);
  });
});

describe("a font that is removed", () => {
  it("leaves the draft and Undo as well", () => {
    const font = { id: "f1", family: "Harbour Serif", styles: ["regular"], bytes: 1 };
    store.fonts = [font];
    editor.change(() => editor.setType("title", "font", font.family));
    store.fontRemoved(font, store.saved.appearance);
    expect(store.appearance.styles).toBeUndefined();
    expect(editor.canUndo).toBe(false);
  });
});

describe("where a save stands", () => {
  it("is updating until visitors get it, then live", async () => {
    await settleSite();
    const stage = async () => ((await (await fetch(`/ctrl/api/update-stage?job=${store.job}`, { method: "GET" })).json()) as { stage: string }).stage;
    editor.change(() => editor.setSwatch("accent", "#155E75"));
    await store.save();
    expect(store.job).toBeTruthy();
    expect(["updating", "live"]).toContain(await stage());
    await settleSite();
    expect(await stage()).toBe("live");
  });
});
