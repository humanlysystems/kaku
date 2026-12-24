// What an imported body does with its images once the import knows which were copied into Media.
// The public site allows pictures from its own address only (img-src 'self' data:), so a body never
// keeps an image that points elsewhere: a copied image points at its copy, and one that could not be
// copied becomes a plain paragraph with its description and caption, linked to the original address
// when that is a web address. The paragraph carries the image's attributes in a mark only the import
// writes, and Try again turns that paragraph, and no other, back into the image once the copy succeeds.

import { checkedBody, STAND_IN_MARK, type StandInImage } from "../content/body";
import { safeUrl } from "../lib/html";
import { imageFileName } from "./media";

interface JsonMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface JsonNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
  marks?: JsonMark[];
}

/** A Media copy's address starts with a slash; anything else (https:, zip:, __GHOST_URL__) is from outside. */
const isOutside = (src: string): boolean => !src.startsWith("/");

/** The original address a link may point at: a web address only, never zip: or a placeholder. */
const linkable = (src: string): string | null => (/^https?:\/\//i.test(src) && safeUrl(src) ? src : null);

/** What a stand-in paragraph says: the image's description and caption, or its address when it has neither. */
function standInWords(image: StandInImage): string {
  const said = [image.alt.trim(), image.caption.trim()].filter((words, index, all) => words !== "" && all.indexOf(words) === index);
  // Two sentences, the description first, so the caption readers would have seen under the photo stays.
  if (said.length > 0) return said.reduce((text, words) => `${text}${/[.!?]$/.test(text) ? "" : "."} ${words}`);
  return linkable(image.src) ?? imageFileName(image.src.replace(/^zip:/, ""));
}

/**
 * The paragraph that stands in for an image that is not in Media. Its text carries the stand-in mark
 * with the image's own attributes, which is how Try again knows the paragraph is one the import wrote.
 */
function standIn(image: StandInImage): JsonNode {
  const href = linkable(image.src);
  // An address with no site to fetch from (a __GHOST_URL__ image in an export without its address) can
  // never be copied, so its stand-in carries no mark and keeps no trace of the placeholder.
  const copyable = href !== null || image.src.startsWith("zip:");
  const marks: JsonMark[] = [...(href ? [{ type: "link", attrs: { href } }] : []), ...(copyable ? [{ type: STAND_IN_MARK, attrs: { image } }] : [])];
  return { type: "paragraph", content: [{ type: "text", text: standInWords(image), ...(marks.length > 0 ? { marks } : {}) }] };
}

/**
 * The image a stand-in paragraph came from, once its copy is in Media. Only a paragraph the import
 * wrote and nobody has changed since qualifies: a paragraph of a single text carrying the stand-in
 * mark, with the words the import gave it. A paragraph that merely links to the image's address,
 * such as a "Download original" link, is left alone.
 */
function restored(node: JsonNode, copies: ReadonlyMap<string, string>): JsonNode | null {
  if (node.type !== "paragraph" || node.content?.length !== 1) return null;
  const [only] = node.content;
  const image = only?.type === "text" ? only.marks?.find((mark) => mark.type === STAND_IN_MARK)?.attrs?.image : undefined;
  if (!isStandIn(image) || only!.text !== standInWords(image)) return null;
  const copy = copies.get(image.src);
  return copy ? { type: "image", attrs: { ...image, src: copy } } : null;
}

const isStandIn = (value: unknown): value is StandInImage => {
  const image = value as Partial<StandInImage> | null | undefined;
  return typeof image?.src === "string" && typeof image.alt === "string" && typeof image.caption === "string";
};

/**
 * The body with every image settled: copied ones pointing at Media, the rest as stand-in paragraphs,
 * and stand-ins whose image is now copied turned back into images. Null when nothing changed.
 */
export function settleImages(body: string, copies: ReadonlyMap<string, string>): string | null {
  if (!body) return null;
  let changed = false;
  const settle = (node: JsonNode): JsonNode => {
    if (node.type === "image" && typeof node.attrs?.src === "string") {
      const src = node.attrs.src;
      const copy = copies.get(src);
      if (copy) {
        changed = true;
        return { ...node, attrs: { ...node.attrs, src: copy } };
      }
      if (isOutside(src)) {
        changed = true;
        return standIn({ src, alt: String(node.attrs.alt ?? ""), caption: String(node.attrs.caption ?? "") });
      }
      return node;
    }
    const image = restored(node, copies);
    if (image) {
      changed = true;
      return image;
    }
    return node.content ? { ...node, content: node.content.map(settle) } : node;
  };
  const document = settle(JSON.parse(body) as JsonNode);
  return changed ? checkedBody(JSON.stringify(document)) : null;
}
