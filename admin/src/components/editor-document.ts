// The editor's view of an entry's body (src/content/body.ts): the node and mark types its commands use,
// and the body as blocks of text for comparing two versions. No DOM code here.

import type { MarkType, Node as ProseNode, NodeType } from "prosemirror-model";
import { bodySchema, type GalleryImage, lineText, readBody, tableText } from "../../../src/content/body";

export { bodySchema };

function nodeType(name: string): NodeType {
  const type = (bodySchema.nodes as unknown as Record<string, NodeType | undefined>)[name];
  if (!type) throw new Error(`The editor schema has no ${name} node.`);
  return type;
}

function markType(name: string): MarkType {
  const type = (bodySchema.marks as unknown as Record<string, MarkType | undefined>)[name];
  if (!type) throw new Error(`The editor schema has no ${name} mark.`);
  return type;
}

/** The node and mark types the editor's commands use, looked up once by name. */
export const NODES = {
  paragraph: nodeType("paragraph"),
  heading: nodeType("heading"),
  blockquote: nodeType("blockquote"),
  code_block: nodeType("code_block"),
  horizontal_rule: nodeType("horizontal_rule"),
  image: nodeType("image"),
  gallery: nodeType("gallery"),
  hard_break: nodeType("hard_break"),
  bullet_list: nodeType("bullet_list"),
  ordered_list: nodeType("ordered_list"),
  list_item: nodeType("list_item"),
  embed: nodeType("embed"),
  support: nodeType("support"),
  table: nodeType("table"),
  table_row: nodeType("table_row"),
  table_header: nodeType("table_header"),
  table_cell: nodeType("table_cell"),
} satisfies Record<string, NodeType>;

export const MARKS = { strong: markType("strong"), em: markType("em"), link: markType("link"), code: markType("code") };

const imageText = (image: ProseNode): string => [`[Image: ${(image.attrs.alt as string) || "no description"}]`, image.attrs.caption as string].filter(Boolean).join(" ");

/** A gallery as one line per photo, each named like an image, so a diff shows a photo added, moved or recaptioned. */
const galleryText = (gallery: ProseNode): string =>
  (gallery.attrs.images as GalleryImage[]).map((image) => [`[Image: ${image.alt || "no description"}]`, image.caption].filter(Boolean).join(" ")).join("\n");

/** The plain text of a block, with images (and their captions) and embeds named so a diff can show them. */
export function blockText(node: ProseNode): string {
  switch (node.type) {
    case NODES.embed:
      return node.attrs.url as string;
    case NODES.support:
      return "[Support button]";
    case NODES.table:
      return tableText(node);
    case NODES.horizontal_rule:
      return "···";
    case NODES.image:
      return imageText(node);
    case NODES.gallery:
      return galleryText(node);
    default:
      return node.isTextblock ? lineText(node) : node.children.map(blockText).filter(Boolean).join("\n");
  }
}

/** A top-level block as a kind and its text, for comparing two versions of a body. */
export interface TextBlock {
  kind: "heading2" | "heading3" | "paragraph" | "quote" | "code" | "list" | "divider" | "embed" | "table" | "image";
  text: string;
}

function blockKind(node: ProseNode): TextBlock["kind"] {
  switch (node.type.name) {
    case "heading":
      return (node.attrs.level as number) === 2 ? "heading2" : "heading3";
    case "blockquote":
      return "quote";
    case "code_block":
      return "code";
    case "bullet_list":
    case "ordered_list":
      return "list";
    case "horizontal_rule":
      return "divider";
    case "embed":
      return "embed";
    case "table":
      return "table";
    case "image":
    case "gallery":
      return "image";
    default:
      return "paragraph";
  }
}

export function textBlocks(body: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  readBody(body).forEach((node) => {
    const text = blockText(node);
    if (text) blocks.push({ kind: blockKind(node), text });
  });
  return blocks;
}
