// THIRD_PARTY_NOTICES.txt carries the licence of every component Kaku serves. Each run-time package,
// each package it depends on, and each font must appear at its installed version, or the file is stale: run
// node scripts/third-party-notices.mjs after changing a dependency.

import { describe, expect, it } from "vitest";
import notices from "../THIRD_PARTY_NOTICES.txt?raw";
import packageJson from "../package.json";

interface PackageJson {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
}

// The globs read the top-level node_modules only. A second version installed nested under another package
// is not seen here; `node scripts/third-party-notices.mjs --check`, which resolves each import the way
// Node does and runs in `npm run check` in CI, fails on it instead.
const manifests = import.meta.glob(["../node_modules/*/package.json", "../node_modules/@*/*/package.json"], { import: "default", eager: true }) as Record<string, PackageJson>;
const installed = new Map(Object.values(manifests).map((manifest) => [manifest.name, manifest]));

/** Packages in package.json that end up in what Kaku serves: its dependencies and the editor's ProseMirror modules. */
const roots = [...Object.keys(packageJson.dependencies), ...Object.keys(packageJson.devDependencies).filter((name) => name.startsWith("prosemirror-") || name.startsWith("@fontsource/"))];

/** The served packages and everything they depend on, as the generator walks them. */
function servedPackages(): PackageJson[] {
  const found = new Map<string, PackageJson>();
  const visit = (name: string): void => {
    const manifest = installed.get(name);
    if (!manifest || found.has(name)) return;
    found.set(name, manifest);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency);
  };
  roots.forEach(visit);
  return [...found.values()];
}

describe("the third-party notices", () => {
  it("name every served package, its dependencies and every font at the installed version", () => {
    const served = servedPackages();
    expect(roots.every((name) => installed.has(name))).toBe(true);
    expect(served.map(({ name }) => name)).toEqual(expect.arrayContaining(["orderedmap", "w3c-keyname", "@noble/hashes"]));
    for (const { name, version } of served) expect(notices, name).toContain(`${name} ${version}`);
  });
});
