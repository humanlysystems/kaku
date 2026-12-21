// Markdown in and out of the editor (docs/design.md, "Editor and content format"). Entries are stored
// as CommonMark plus GitHub tables with raw HTML switched off. This module holds no DOM code, so the
// parser and serializer can be exercised without a browser.
//
// Two additions to plain CommonMark:
// - Embeds. A paragraph that holds nothing but one allowlisted YouTube or Vimeo address, such as
//   `https://www.youtube.com/watch?v=aaaaaaaaaaa` or `https://vimeo.com/123456`, is an embed. The
//   Markdown stays readable as a bare link anywhere else, and the site's renderer turns that same
//   paragraph into a player. Any other address in a paragraph of its own stays a plain paragraph.
// - Tables. The editor does not edit tables; it keeps each one as the exact Markdown lines it was
//   written in and writes them back unchanged.
// - Support blocks. A paragraph that holds nothing but `[[support]]` is where the owner's support
//   button goes (Integrations › Support links). The marker holds no address, so the button always
//   follows the current support link, and turning the link off or removing it takes every block
//   off the site at the next publish.

import MarkdownIt, { type MarkdownIt as MarkdownEngine, type StateBlock } from "markdown-it";
import { defaultMarkdownParser, defaultMarkdownSerializer, MarkdownParser, MarkdownSerializer, type MarkdownSerializerState, schema as markdownSchema } from "prosemirror-markdown";
import { type MarkType, type Node as ProseNode, type NodeType, Schema } from "prosemirror-model";

export type EmbedProvider = "youtube" | "vimeo";

const YOUTUBE_ID = "[A-Za-z0-9_-]{11}";
const SAFE_QUERY = "[A-Za-z0-9_=&.%-]*";

/** The allowlist: only these address shapes become embeds. Each is anchored at both ends. */
const EMBED_PATTERNS: { provider: EmbedProvider; pattern: RegExp }[] = [
  { provider: "youtube", pattern: new RegExp(`^https://(?:www\\.|m\\.)?youtube\\.com/watch\\?v=${YOUTUBE_ID}(?:&${SAFE_QUERY})?$`) },
  { provider: "youtube", pattern: new RegExp(`^https://youtu\\.be/${YOUTUBE_ID}(?:\\?${SAFE_QUERY})?$`) },
  { provider: "youtube", pattern: new RegExp(`^https://(?:www\\.)?youtube\\.com/shorts/${YOUTUBE_ID}$`) },
  { provider: "youtube", pattern: new RegExp(`^https://(?:www\\.)?youtube-nocookie\\.com/embed/${YOUTUBE_ID}$`) },
  { provider: "vimeo", pattern: /^https:\/\/(?:www\.)?vimeo\.com\/\d{1,12}(?:\/[A-Za-z0-9]{1,20})?$/ },
  { provider: "vimeo", pattern: /^https:\/\/player\.vimeo\.com\/video\/\d{1,12}$/ },
];

/** The Markdown a Support block is stored as, on a line of its own. */
export const SUPPORT_MARKER = "[[support]]";

/** Which provider an address belongs to, or null when it is not an allowed embed. */
export function embedProvider(url: string): EmbedProvider | null {
  const trimmed = url.trim();
  return EMBED_PATTERNS.find((entry) => entry.pattern.test(trimmed))?.provider ?? null;
}

export const editorSchema = new Schema({
  nodes: markdownSchema.spec.nodes.append({
    embed: {
      group: "block",
      atom: true,
      selectable: true,
      draggable: true,
      attrs: { url: { validate: "string" } },
      parseDOM: [{ tag: "figure[data-embed]", getAttrs: (dom) => ({ url: (dom as HTMLElement).dataset.embed ?? "" }) }],
      toDOM: (node) => ["figure", { "data-embed": node.attrs.url as string, class: "ed-embed" }, ["span", { class: "ed-embed-kind" }, embedProvider(node.attrs.url as string) === "vimeo" ? "Vimeo video" : "YouTube video"], ["span", { class: "ed-embed-url" }, node.attrs.url as string]],
    },
    support: {
      group: "block",
      atom: true,
      selectable: true,
      draggable: true,
      parseDOM: [{ tag: "figure[data-support]" }],
      toDOM: () => ["figure", { "data-support": "", class: "ed-support" }, ["span", { class: "ed-support-kind" }, "Support button"], ["span", { class: "ed-support-note" }, "Shows your support link from Integrations"]],
    },
    table: {
      group: "block",
      atom: true,
      selectable: true,
      attrs: { markdown: { validate: "string" } },
      // Drawn by a node view in the editor; this plain form is the fallback for copying.
      toDOM: (node) => ["pre", { class: "ed-table-source" }, node.attrs.markdown as string],
    },
  }),
  marks: markdownSchema.spec.marks,
});

function nodeType(name: string): NodeType {
  const type = (editorSchema.nodes as unknown as Record<string, NodeType | undefined>)[name];
  if (!type) throw new Error(`The editor schema has no ${name} node.`);
  return type;
}

function markType(name: string): MarkType {
  const type = (editorSchema.marks as unknown as Record<string, MarkType | undefined>)[name];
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
  hard_break: nodeType("hard_break"),
  bullet_list: nodeType("bullet_list"),
  ordered_list: nodeType("ordered_list"),
  list_item: nodeType("list_item"),
  embed: nodeType("embed"),
  support: nodeType("support"),
  table: nodeType("table"),
} satisfies Record<string, NodeType>;

export const MARKS = { strong: markType("strong"), em: markType("em"), link: markType("link"), code: markType("code") };

type BlockRule = (state: StateBlock, startLine: number, endLine: number, silent: boolean) => boolean;

/**
 * Wraps markdown-it's own table rule: when it matches, the tokens it made are swapped for one token
 * holding the table's source lines. getLines strips list indentation and quote markers, so a table
 * inside a list or quote is stored without them and the serializer adds them back.
 */
function keepTableSource(md: MarkdownEngine): void {
  // __rules__ is markdown-it's internal list; it is the only way to reach the built-in rule to wrap it.
  const original = md.block.ruler.__rules__.find((rule) => rule.name === "table")?.fn as BlockRule | undefined;
  if (!original) throw new Error("markdown-it has no table rule to wrap.");
  const wrapped: BlockRule = (state, startLine, endLine, silent) => {
    const tokenCount = state.tokens.length;
    if (!original(state, startLine, endLine, silent)) return false;
    if (silent) return true;
    const source = state.getLines(startLine, state.line, state.blkIndent, false).replace(/\n+$/, "");
    state.tokens.length = tokenCount;
    const token = state.push("kaku_table", "table", 0);
    token.content = source;
    token.map = [startLine, state.line];
    return true;
  };
  md.block.ruler.at("table", wrapped, { alt: ["paragraph", "reference"] });
}

/** Turns a top-level paragraph that holds only an allowlisted video address into one embed token. */
function findEmbeds(md: MarkdownEngine): void {
  md.core.ruler.after("block", "kaku_embed", (state) => {
    const tokens = state.tokens;
    for (let index = tokens.length - 3; index >= 0; index--) {
      const [open, inline, close] = [tokens[index], tokens[index + 1], tokens[index + 2]];
      if (open?.type !== "paragraph_open" || open.level !== 0 || inline?.type !== "inline" || close?.type !== "paragraph_close") continue;
      if (!embedProvider(inline.content)) continue;
      const embed = new state.Token("kaku_embed", "figure", 0);
      embed.attrSet("src", inline.content.trim());
      embed.map = open.map;
      embed.block = true;
      tokens.splice(index, 3, embed);
    }
  });
}

/** Turns a top-level paragraph that holds only the support marker into one support token. */
function findSupportBlocks(md: MarkdownEngine): void {
  md.core.ruler.after("block", "kaku_support", (state) => {
    const tokens = state.tokens;
    for (let index = tokens.length - 3; index >= 0; index--) {
      const [open, inline, close] = [tokens[index], tokens[index + 1], tokens[index + 2]];
      if (open?.type !== "paragraph_open" || open.level !== 0 || inline?.type !== "inline" || close?.type !== "paragraph_close") continue;
      if (inline.content.trim() !== SUPPORT_MARKER) continue;
      const support = new state.Token("kaku_support", "figure", 0);
      support.map = open.map;
      support.block = true;
      tokens.splice(index, 3, support);
    }
  });
}

function markdownEngine(): MarkdownEngine {
  const md = MarkdownIt("commonmark", { html: false }).enable("table");
  keepTableSource(md);
  findEmbeds(md);
  findSupportBlocks(md);
  return md;
}

const parser = new MarkdownParser(editorSchema, markdownEngine(), {
  ...defaultMarkdownParser.tokens,
  kaku_embed: { node: "embed", getAttrs: (token) => ({ url: token.attrGet("src") ?? "" }) },
  kaku_table: { node: "table", getAttrs: (token) => ({ markdown: token.content }) },
  kaku_support: { node: "support" },
});

const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    // A hyphen is the bullet most people type; the library's default is an asterisk.
    bullet_list(state: MarkdownSerializerState, node: ProseNode) {
      state.renderList(node, "  ", () => "- ");
    },
    embed(state: MarkdownSerializerState, node: ProseNode) {
      // Unescaped: an address with an underscore must stay an address.
      state.text(node.attrs.url as string, false);
      state.closeBlock(node);
    },
    table(state: MarkdownSerializerState, node: ProseNode) {
      state.text(node.attrs.markdown as string, false);
      state.closeBlock(node);
    },
    support(state: MarkdownSerializerState, node: ProseNode) {
      // Unescaped: escaped brackets would turn the marker into plain text.
      state.text(SUPPORT_MARKER, false);
      state.closeBlock(node);
    },
  },
  defaultMarkdownSerializer.marks,
);

/** Parses stored Markdown into an editor document. An empty body gives one empty paragraph. */
export function parseMarkdown(markdown: string): ProseNode {
  return parser.parse(markdown) ?? editorSchema.topNodeType.createAndFill()!;
}

/** Writes an editor document back to Markdown, ending without trailing blank lines. */
export function serializeMarkdown(doc: ProseNode): string {
  return serializer.serialize(doc, { tightLists: true }).replace(/\s+$/, "");
}

export interface TableCells {
  header: string[];
  rows: string[][];
  align: ("left" | "center" | "right" | null)[];
}

const tableReader = MarkdownIt("commonmark", { html: false }).enable("table");

/** A stored table's cells as plain source text, so the editor can draw it without editing it. */
export function tableCells(markdown: string): TableCells {
  const cells: TableCells = { header: [], rows: [], align: [] };
  let inHeader = false;
  let row: string[] | null = null;
  for (const token of tableReader.parse(markdown, {})) {
    if (token.type === "thead_open") inHeader = true;
    else if (token.type === "thead_close") inHeader = false;
    else if (token.type === "tr_open") row = [];
    else if (token.type === "tr_close" && row) {
      if (inHeader) cells.header = row;
      else cells.rows.push(row);
      row = null;
    } else if ((token.type === "th_open" || token.type === "td_open") && inHeader) cells.align.push((/text-align:(\w+)/.exec(String(token.attrGet("style") ?? ""))?.[1] as TableCells["align"][number]) ?? null);
    else if (token.type === "inline" && row) row.push(token.content);
  }
  return cells;
}

/** The plain text of a block, with images and embeds named so a diff can show them. */
export function blockText(node: ProseNode): string {
  if (node.type.name === "embed") return node.attrs.url as string;
  if (node.type.name === "table") return node.attrs.markdown as string;
  if (node.type.name === "horizontal_rule") return "···";
  return node.textBetween(0, node.content.size, "\n", (leaf) => (leaf.type.name === "image" ? `[Image: ${(leaf.attrs.alt as string) || "no description"}]` : leaf.type.name === "hard_break" ? "\n" : ""));
}

/** A top-level block as a kind and its text, for comparing two versions of a body. */
export interface TextBlock {
  kind: "heading2" | "heading3" | "paragraph" | "quote" | "code" | "list" | "divider" | "embed" | "table";
  text: string;
}

function blockKind(node: ProseNode): TextBlock["kind"] {
  switch (node.type.name) {
    case "heading":
      return (node.attrs.level as number) <= 2 ? "heading2" : "heading3";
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
    default:
      return "paragraph";
  }
}

export function textBlocks(markdown: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  parseMarkdown(markdown).forEach((node) => {
    const text = blockText(node);
    if (text || node.type.name === "horizontal_rule") blocks.push({ kind: blockKind(node), text });
  });
  return blocks;
}
