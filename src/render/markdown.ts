// Turns an entry's Markdown into HTML for the public site. Raw HTML in Markdown is switched off, so
// markdown-it escapes it as text; its link check refuses javascript:, vbscript:, file: and data:
// URLs. On top of that every link and image address goes through safeUrl, images from the media
// library get their size and WebP copies, and a paragraph holding only a YouTube or Vimeo address
// becomes a privacy-friendly embed. That is the whole allowlist: no other markup can reach a page.

import type { PublicSupportLink } from "./input";
import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { escapeHtml, raw, safeUrl, type SafeHtml } from "../lib/html";
import { slugify } from "../lib/paths";
import { videoLink } from "../lib/video-links";
import type { MediaRef } from "./types";

/** Looks up a /media/ address in the build input; null for anything that is not a known file. */
export type MediaLookup = (url: string) => MediaRef | null;

const HEADING_ID_CHARS = 80;
const WORDS_PER_MINUTE = 230;

/** Each paragraph's three tokens, in page order. */
function* paragraphs<T extends { type: string }>(tokens: readonly T[]): Generator<{ open: T; inline: T; close: T }> {
  for (let index = 0; index + 2 < tokens.length; index++) {
    const [open, inline, close] = [tokens[index], tokens[index + 1], tokens[index + 2]];
    if (open?.type === "paragraph_open" && inline?.type === "inline" && close?.type === "paragraph_close") yield { open, inline, close };
  }
}

function createRenderer(lookup: MediaLookup, support: PublicSupportLink | null): InstanceType<typeof MarkdownIt> {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: true });
  const defaultValidate = md.validateLink.bind(md);
  md.validateLink = (url: string) => defaultValidate(url) && safeUrl(url) !== null;

  md.renderer.rules.image = (tokens, index) => {
    const token = tokens[index] as Token;
    const src = token.attrGet("src") ?? "";
    const alt = token.children ? md.renderer.renderInlineAsText(token.children, md.options, {}) : token.content;
    const media = lookup(src);
    const size = media?.width && media.height ? ` width="${media.width}" height="${media.height}"` : "";
    const srcset = media?.srcset ? ` srcset="${escapeHtml(media.srcset)}" sizes="(min-width: 760px) 720px, 100vw"` : "";
    const title = token.attrGet("title");
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt || media?.alt || "")}"${size}${srcset} loading="lazy" decoding="async"${title ? ` title="${escapeHtml(title)}"` : ""}>`;
  };

  const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
  md.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const token = tokens[index] as Token;
    const href = token.attrGet("href") ?? "";
    // Links to other sites get noopener so the target page cannot reach back into this one.
    if (/^https?:\/\//i.test(href)) token.attrSet("rel", "noopener");
    return defaultLinkOpen(tokens, index, options, env, self);
  };

  md.renderer.rules.heading_open = (tokens, index, options, env, self) => {
    const inline = tokens[index + 1] as Token | undefined;
    const used = ((env as { ids?: Set<string> }).ids ??= new Set<string>());
    let id = slugify(inline?.content ?? "", HEADING_ID_CHARS);
    for (let suffix = 2; used.has(id); suffix++) id = `${slugify(inline?.content ?? "", HEADING_ID_CHARS)}-${suffix}`;
    used.add(id);
    (tokens[index] as Token).attrSet("id", id);
    return self.renderToken(tokens, index, options);
  };

  // A paragraph holding only one image is a photo of its own. The classes let a theme place it by its
  // shape, and the image's Markdown title, which the editor writes as the caption, shows under it.
  md.core.ruler.push("photo_blocks", (state) => {
    for (const { open, inline, close } of paragraphs(state.tokens)) {
      const image = inline.children?.length === 1 ? inline.children[0] : undefined;
      if (image?.type !== "image" || open.hidden) continue;
      const media = lookup(String(image.attrGet("src") ?? ""));
      open.attrJoin("class", "photo-block");
      if (media?.width && media.height && media.height > media.width) open.attrJoin("class", "photo-tall");
      const caption = String(image.attrGet("title") ?? "").trim();
      if (!caption) continue;
      image.attrs = image.attrs?.filter(([name]) => name !== "title") ?? null;
      const figcaption = new state.Token("html_inline", "", 0);
      figcaption.content = `<figcaption>${escapeHtml(caption)}</figcaption>`;
      inline.children = [image, figcaption];
      open.tag = close.tag = "figure";
    }
  });

  // A paragraph holding only a link that ends in an arrow is a way onward, not part of the text, so
  // themes set it as a small link of its own.
  md.core.ruler.push("standalone_links", (state) => {
    for (const { open, inline } of paragraphs(state.tokens)) {
      const children = inline.children ?? [];
      if (children[0]?.type !== "link_open" || children.at(-1)?.type !== "link_close" || children.filter((token) => token.type === "link_open").length !== 1) continue;
      if (/(?:→|->)\s*$/.test(md.renderer.renderInlineAsText(children, md.options, {}))) open.attrJoin("class", "standalone-link");
    }
  });

  // A paragraph whose only content is a video link becomes an embed, as the editor writes it.
  md.core.ruler.push("video_embeds", (state) => {
    const tokens = state.tokens;
    for (let index = 0; index + 2 < tokens.length; index++) {
      const [open, inline, close] = [tokens[index], tokens[index + 1], tokens[index + 2]];
      if (!open || !inline || !close || open.type !== "paragraph_open" || inline.type !== "inline" || close.type !== "paragraph_close") continue;
      const embed = videoLink(inline.content)?.player;
      if (!embed) continue;
      const block = new state.Token("html_block", "", 0);
      block.content = `<figure class="embed"><iframe src="${escapeHtml(embed)}" title="Video" loading="lazy" allow="fullscreen; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe></figure>\n`;
      tokens.splice(index, 3, block);
    }
  });
  // The editor's Support block is a paragraph holding only [[support]]. It becomes the owner's
  // support link, or disappears when no support link is on, so the marker never shows as text.
  md.core.ruler.push("support_blocks", (state) => {
    const tokens = state.tokens;
    for (let index = 0; index + 2 < tokens.length; index++) {
      const [open, inline, close] = [tokens[index], tokens[index + 1], tokens[index + 2]];
      if (!open || !inline || !close || open.type !== "paragraph_open" || inline.type !== "inline" || close.type !== "paragraph_close") continue;
      if (inline.content.trim() !== SUPPORT_MARKER) continue;
      const block = new state.Token("html_block", "", 0);
      block.content = support && safeUrl(support.url) ? `<p class="support-block"><a class="support-button" href="${escapeHtml(support.url)}" rel="noopener">${escapeHtml(support.buttonText)}</a></p>\n` : "";
      tokens.splice(index, 3, block);
    }
  });
  return md;
}

export interface RenderedMarkdown {
  html: SafeHtml;
  readingMinutes: number;
}

/** The marker the editor writes for a Support block. */
export const SUPPORT_MARKER = "[[support]]";

export function renderMarkdown(markdown: string, lookup: MediaLookup, support: PublicSupportLink | null = null): RenderedMarkdown {
  const words = markdown.split(/\s+/).filter((word) => word && word !== SUPPORT_MARKER).length;
  return { html: raw(createRenderer(lookup, support).render(markdown)), readingMinutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) };
}

/** Plain text of a Markdown body, for descriptions and llms-full.txt. */
export function markdownToText(markdown: string): string {
  const md = new MarkdownIt({ html: false });
  return md
    .parse(markdown, {})
    .filter((token) => token.type === "inline" && token.content.trim() !== SUPPORT_MARKER)
    .map((token) => token.content.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, ""))
    .join("\n\n");
}
