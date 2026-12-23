// The editor's Markdown and the comparison that Revisions and the conflict view draw from it.

import { describe, expect, it } from "vitest";
import { diffBodies } from "#admin/components/editor-diff";
import { parseMarkdown, serializeMarkdown } from "#admin/components/editor-markdown";

const PHOTO = '![A mug on a sill](/media/mug.jpg "Early light")';

describe("images in the editor", () => {
  it("keeps a caption as the image's Markdown title", () => {
    expect(serializeMarkdown(parseMarkdown(PHOTO))).toBe(PHOTO);
  });

  it("marks an image on its own, so an unchanged one can be left out of the comparison", () => {
    const changes = diffBodies(`Before.\n\n${PHOTO}`, `After.\n\n${PHOTO}`);
    expect(changes.filter((change) => change.kind === "same").map((change) => change.block?.kind)).toEqual(["image"]);
  });

  it("shows a changed caption as a difference", () => {
    const changes = diffBodies(PHOTO, PHOTO.replace("Early light", "Late light"));
    expect(changes.every((change) => change.kind === "same")).toBe(false);
  });
});
