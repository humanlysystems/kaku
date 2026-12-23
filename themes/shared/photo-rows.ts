// Puts a tall photo beside the block of text before it. The writer chooses this by order alone: a quote
// or a paragraph, then a photo on its own line that is taller than it is wide. It needs a wrapper that
// Markdown cannot write, so it is added to the rendered entry, whose markup comes only from
// src/render/markdown.ts: text and attributes there have `<` and `>` escaped, so a tag is always a tag.

import { raw, type SafeHtml } from "../../src/lib/html";

const LEAD = {
  quote: String.raw`<blockquote>(?:(?!</?blockquote>)[\s\S])*</blockquote>`,
  // A plain paragraph only: photos and standalone links carry a class.
  paragraph: String.raw`<p>(?!<img )(?:(?!</p>)[\s\S])*</p>`,
};
const TALL_PHOTO = String.raw`<(p|figure) class="photo-block photo-tall">(?:(?!</\3>)[\s\S])*</\3>`;

/**
 * Wraps each such pair in `<div class="beside">`. A pair inside a list or a quote is wrapped too, so
 * themes style only `.prose > .beside`.
 */
export const besideTallPhotos = (body: SafeHtml, lead: keyof typeof LEAD): SafeHtml =>
  raw(body.value.replace(new RegExp(`(${LEAD[lead]})\\s*(${TALL_PHOTO})`, "g"), (_pair, text: string, photo: string) => `<div class="beside">${text}${photo}</div>`));
