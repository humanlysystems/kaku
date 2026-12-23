// The comparison that Revisions and the conflict view draw from two stored bodies.

import { describe, expect, it } from "vitest";
import { diffBodies } from "#admin/components/editor-diff";
import { paragraph, photo, stored } from "./body";

const mug = (caption: string) => photo("/media/mug.jpg", "A mug on a sill", caption);

describe("comparing two bodies", () => {
  it("marks an image on its own, so an unchanged one can be left out of the comparison", () => {
    const changes = diffBodies(stored(paragraph("Before."), mug("Early light")), stored(paragraph("After."), mug("Early light")));
    expect(changes.filter((change) => change.kind === "same").map((change) => change.block?.kind)).toEqual(["image"]);
  });

  it("shows a changed caption as a difference", () => {
    const changes = diffBodies(stored(mug("Early light")), stored(mug("Late light")));
    expect(changes.every((change) => change.kind === "same")).toBe(false);
  });

  it("compares lists and quotes line by line", () => {
    const list = (...items: string[]) => stored({ type: "bullet_list", content: items.map((item) => ({ type: "list_item", content: [paragraph(item)] })) });
    expect(diffBodies(list("Tea", "Bread"), list("Tea", "Bread"))[0]?.block).toEqual({ kind: "list", text: "Tea\nBread" });
  });
});
