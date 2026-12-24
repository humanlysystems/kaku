// Tumblr's export (your blog's settings › Export): a zip, sometimes holding a second zip named
// posts.zip, with the posts in one of two layouts. Older exports have posts/posts.xml (or posts.xml),
// Tumblr's v1 API XML with one <post> per post; newer ones have one HTML file per post under
// posts/html/, with its date and tags in a footer. Pictures sit in a media/ folder beside them.
// Tumblr has no pages, categories or comments in its export.

import { type ImportedItem, type ParsedExport, isoDate, originOf, PACKED_PREFIX, pathOf } from "../model";
import { findElement, findElements, hasClass, htmlText, parseHtml, serialiseHtml, type HtmlNode } from "../html";
import { childText, childrenNamed, firstChild, parseXml, textOf, type XmlElement } from "../xml";
import { type PackedFiles, packedPictures, textFile } from "./packed";
import { slugify } from "../../lib/paths";

export class TumblrError extends Error {}

/** The body of one v1 <post>, by its type, as HTML. */
function postHtml(post: XmlElement): { title: string; html: string } {
  const field = (name: string) => textOf(firstChild(post, name));
  switch (post.attributes.type) {
    case "photo": {
      const largest = childrenNamed(post, "photo-url").sort((left, right) => Number(right.attributes["max-width"] ?? 0) - Number(left.attributes["max-width"] ?? 0))[0];
      return { title: "", html: `${largest ? `<figure><img src="${escapeAttribute(textOf(largest))}"></figure>` : ""}${field("photo-caption")}` };
    }
    case "quote":
      return { title: "", html: `<blockquote>${field("quote-text")}</blockquote><p>${field("quote-source")}</p>` };
    case "link":
      return { title: field("link-text"), html: `<p><a href="${escapeAttribute(field("link-url"))}">${field("link-text") || field("link-url")}</a></p>${field("link-description")}` };
    case "video":
      return { title: "", html: field("video-caption") };
    case "answer":
      return { title: field("question"), html: field("answer") };
    default:
      return { title: field("regular-title"), html: field("regular-body") };
  }
}

const escapeAttribute = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function fromXml(source: string, now: string): ImportedItem[] {
  const root = parseXml(source);
  const posts = root.name === "tumblr" ? childrenNamed(firstChild(root, "posts") ?? root, "post") : childrenNamed(root, "post");
  return posts.map((post) => {
    const { title, html } = postHtml(post);
    const url = post.attributes["url-with-slug"] ?? post.attributes.url ?? "";
    const path = url ? pathOf(url) : null;
    return {
      key: post.attributes.id ?? "",
      kind: "post",
      title,
      html,
      excerpt: "",
      slug: post.attributes.slug ?? "",
      status: post.attributes.state === "draft" || post.attributes.state === "private" ? "draft" : "published",
      date: isoDate((post.attributes["date-gmt"] ?? "").replace(/ GMT$/, ""), now),
      oldPaths: path ? [path] : [],
      categories: [],
      tags: childrenNamed(post, "tag").map((tag) => textOf(tag).trim()).filter(Boolean),
      authorKey: null,
      comments: [],
      baseUrl: url || null,
    } satisfies ImportedItem;
  });
}

/** "April 3rd, 2021 2:15pm" as an ISO date. */
function footerDate(text: string, now: string): string {
  const cleaned = text.replace(/(\d)(st|nd|rd|th)/, "$1").replace(/(\d)(am|pm)/i, "$1 $2").trim();
  return isoDate(cleaned, now);
}

function fromHtmlFile(path: string, source: string, now: string): ImportedItem {
  const nodes = parseHtml(source);
  const body: HtmlNode[] = (findElement(nodes, (element) => element.tag === "body") ?? { children: nodes }).children;
  const footer = findElement(body, (element) => element.attributes.id === "footer");
  const content = body.filter((node) => node !== footer);
  const heading = findElement(content, (element) => element.tag === "h1");
  const title = heading ? htmlText(heading).trim() : "";
  const timestamp = footer ? findElement(footer.children, (element) => element.attributes.id === "timestamp") : null;
  const tags = footer ? findElements(footer.children, (element) => hasClass(element, "tag")).map((tag) => htmlText(tag).trim().replace(/^#/, "")) : [];
  const id = path.split("/").pop()!.replace(/\.html?$/i, "");
  return {
    key: id,
    kind: "post",
    title,
    html: serialiseHtml(content.filter((node) => node !== heading)),
    excerpt: "",
    slug: slugify(title, 80) || id,
    status: "published",
    date: timestamp ? footerDate(htmlText(timestamp), now) : now,
    oldPaths: [`/post/${id}`],
    categories: [],
    tags: tags.filter(Boolean),
    authorKey: null,
    comments: [],
    baseUrl: `${PACKED_PREFIX}${path}`,
  };
}


export function parseTumblr(files: PackedFiles): Omit<ParsedExport, "source"> {
  const now = new Date().toISOString();
  const xmlPath = [...files.keys()].find((path) => /(^|\/)posts\.xml$/.test(path));
  const htmlPaths = [...files.keys()].filter((path) => /(^|\/)posts\/html\/[^/]+\.html?$/i.test(path)).sort();
  if (!xmlPath && htmlPaths.length === 0) throw new TumblrError("This zip has no Tumblr posts in it. Choose the zip Tumblr's Export sends you, with its posts folder inside.");
  const items = xmlPath ? fromXml(textFile(files, xmlPath) ?? "", now) : htmlPaths.map((path) => fromHtmlFile(path, textFile(files, path) ?? "", now));
  return {
    oldOrigin: originOf(items.find((item) => item.baseUrl?.startsWith("http"))?.baseUrl ?? ""),
    items,
    authors: [],
    categories: [],
    skipped: [],
    imageBytes: {},
    packedImages: packedPictures(files),
  };
}
