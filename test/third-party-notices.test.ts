// THIRD_PARTY_NOTICES.txt carries the licence of every component Kaku serves. Each run-time package
// and font must appear at its installed version, or the file is stale: run
// node scripts/third-party-notices.mjs after changing a dependency.

import { describe, expect, it } from "vitest";
import notices from "../THIRD_PARTY_NOTICES.txt?raw";
import packageJson from "../package.json";

const installed = import.meta.glob("../node_modules/{highlight.js,prosemirror-*,@noble/post-quantum,@fontsource/*}/package.json", { import: "default", eager: true }) as Record<string, { name: string; version: string }>;

/** Packages in package.json that end up in what Kaku serves: its dependencies and the editor's ProseMirror modules. */
const served = [...Object.keys(packageJson.dependencies), ...Object.keys(packageJson.devDependencies).filter((name) => name.startsWith("prosemirror-") || name.startsWith("@fontsource/"))];

describe("the third-party notices", () => {
  it("name every served package and font at its installed version", () => {
    const versions = new Map(Object.values(installed).map(({ name, version }) => [name, version]));
    expect(served.length).toBeGreaterThan(15);
    for (const name of served) expect(notices, name).toContain(`${name} ${versions.get(name)}`);
  });
});
