// What an imported body does with its images once the import knows which were copied into Media.
// The public site allows pictures from its own address only (img-src 'self' data:), so a body never
// keeps an image that points elsewhere: a copied image points at its copy, and one that could not be
// copied becomes a plain paragraph with its description, linked to the original address when that is
// a web address. Try again turns such a paragraph back into the image once the copy succeeds.

import { checkedBody } from "../content/body";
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

/** The paragraph that stands in for an image that is not in Media. */
function standIn(src: string, alt: string, caption: string): JsonNode {
  const href = linkable(src);
  const words = alt.trim() || caption.trim() || (href ?? imageFileName(src.replace(/^zip:/, "")));
  return { type: "paragraph", content: [{ type: "text", text: words, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) }] };
}

/** The image a stand-in paragraph came from, when its link points at an address now copied. */
function restored(node: JsonNode, copies: ReadonlyMap<string, string>): JsonNode | null {
  if (node.type !== "paragraph" || node.content?.length !== 1) return null;
  const [only] = node.content;
  const href = only?.type === "text" && only.marks?.length === 1 && only.marks[0]!.type === "link" ? only.marks[0]!.attrs?.href : undefined;
  if (typeof href !== "string" || !copies.has(href)) return null;
  const alt = only!.text === href ? "" : (only!.text ?? "");
  return { type: "image", attrs: { src: copies.get(href), alt, caption: "" } };
}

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
        return standIn(src, String(node.attrs.alt ?? ""), String(node.attrs.caption ?? ""));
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
