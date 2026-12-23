// Checks which photos besideTallPhotos places beside the text before them, on markup shaped like the
// output of src/render/markdown.ts.

import { describe, expect, it } from "vitest";
import { raw } from "../src/lib/html";
import { besideTallPhotos } from "../themes/shared/photo-rows";

const TALL = '<p class="photo-block photo-tall"><img src="/media/tall.jpg" alt="" width="800" height="1200"></p>';
const TALL_CAPTIONED = '<figure class="photo-block photo-tall"><img src="/media/tall.jpg" alt="A chair" width="800" height="1200"><figcaption>Oak &lt;b&gt; wool</figcaption></figure>';
const WIDE = '<p class="photo-block"><img src="/media/wide.jpg" alt="" width="1200" height="800"></p>';
const QUOTE = "<blockquote>\n<p>One good piece.</p>\n</blockquote>";
const TEXT = "<p>A chair &lt;/p&gt; for <em>a small</em> room.</p>";

const placed = (markup: string, lead: "quote" | "paragraph"): string => besideTallPhotos(raw(markup), lead).value;

describe("besideTallPhotos", () => {
  it("places a tall photo beside the quote or the paragraph before it", () => {
    expect(placed(`${QUOTE}\n${TALL}\n`, "quote")).toBe(`<div class="beside">${QUOTE}${TALL}</div>\n`);
    expect(placed(`${TEXT}\n${TALL}\n`, "paragraph")).toBe(`<div class="beside">${TEXT}${TALL}</div>\n`);
  });

  it("keeps a caption with its photo and escaped text as it was", () => {
    expect(placed(`${TEXT}\n${TALL_CAPTIONED}`, "paragraph")).toBe(`<div class="beside">${TEXT}${TALL_CAPTIONED}</div>`);
  });

  it("takes only the last paragraph before the photo", () => {
    expect(placed(`${TEXT}\n${TEXT}\n${TALL}`, "paragraph")).toBe(`${TEXT}\n<div class="beside">${TEXT}${TALL}</div>`);
  });

  it("leaves wide photos, separated photos and the other kind of text alone", () => {
    for (const markup of [`${QUOTE}\n${WIDE}`, `${QUOTE}\n${TEXT}\n${TALL}`, `${TEXT}\n${TALL}`, `${TALL}\n${QUOTE}`]) expect(placed(markup, "quote")).toBe(markup);
    for (const markup of [`${TEXT}\n${WIDE}`, `${TEXT}\n<h2>Next</h2>\n${TALL}`, `${WIDE}\n${TALL}`]) expect(placed(markup, "paragraph")).toBe(markup);
  });
});
