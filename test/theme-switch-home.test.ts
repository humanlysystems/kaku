// A theme switch rebuilds the home page from the theme's homeDefault. Notes are not a section a theme
// can name, so the owner's Notes block stays, like pages they placed there.

import { describe, expect, it } from "vitest";
import { themeHome } from "../themes/manifests";
import { MANIFESTS } from "../themes/manifests";
import type { HomeBlock, Section } from "../src/db/settings";

const sections = [{ path: "/blog", type: "post" }] as unknown as Section[];

describe("a theme switch's home page", () => {
  it("keeps the owner's Notes block and pages after the theme's blocks", () => {
    const current: HomeBlock[] = [{ kind: "notes", count: 4 }, { kind: "latest", section: "/blog", count: 3 }, { kind: "page", entryId: "p1" }];
    const home = themeHome(MANIFESTS.minimal, sections, current);
    expect(home.filter((block) => block.kind === "notes")).toEqual([{ kind: "notes", count: 4 }]);
    expect(home.filter((block) => block.kind === "page")).toEqual([{ kind: "page", entryId: "p1" }]);
  });
});
