// Every theme folder carries copies of the shared photo files (themes/shared). A change to the shared
// files must reach every copy, or a theme draws the old loading frames and full-screen view.

import { describe, expect, it } from "vitest";
import sharedPhotosCss from "../themes/shared/photos.css?raw";
import sharedPhotoViewer from "../themes/shared/photo-viewer.js?raw";

const cssCopies = import.meta.glob("../themes/*/assets/photos.css", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const viewerCopies = import.meta.glob("../themes/*/assets/scripts/photo-viewer.js", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("the shared photo files", () => {
  it("are read, so the comparison below means something", () => {
    expect(sharedPhotosCss.length).toBeGreaterThan(1000);
    expect(sharedPhotoViewer.length).toBeGreaterThan(1000);
    expect(Object.keys(cssCopies).length).toBeGreaterThan(30);
  });

  it("match every theme's copy", () => {
    for (const [path, copy] of Object.entries(cssCopies)) expect(copy, path).toBe(sharedPhotosCss);
    for (const [path, copy] of Object.entries(viewerCopies)) expect(copy, path).toBe(sharedPhotoViewer);
  });
});
