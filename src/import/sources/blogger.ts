// Blogger's export, as Google Takeout gives it (Blogger/Blogs/<blog>/feed.atom) or as the older
// Settings › Back up content gives it (blog-<date>.xml). Both are Atom feeds with one entry per post,
// page and comment. The Takeout file marks each with <blogger:type> and <blogger:status>; the older
// one with a kind category and <app:draft>. Labels are categories with no kind scheme.

import { type ImportedComment, type ImportedItem, type ParsedExport, isoDate, originOf, pathOf } from "../model";
import { childText, childrenNamed, firstChild, parseXml, textOf, type XmlElement, XmlError } from "../xml";

const KIND_SCHEME = "http://schemas.google.com/g/2005#kind";

/** "post", "page", "comment" or something else, from either export's marking. */
function kindOf(entry: XmlElement): string {
  const typed = childText(entry, "blogger:type").toLowerCase();
  if (typed) return typed;
  const term = childrenNamed(entry, "category").find((category) => category.attributes.scheme === KIND_SCHEME)?.attributes.term ?? "";
  return term.slice(term.lastIndexOf("#") + 1);
}

const isDraft = (entry: XmlElement): boolean => {
  const status = childText(entry, "blogger:status").toUpperCase();
  if (status) return status !== "LIVE";
  const control = firstChild(entry, "app:control");
  return control ? childText(control, "app:draft") === "yes" : false;
};

const isDeleted = (entry: XmlElement): boolean => childText(entry, "blogger:status").toUpperCase() === "DELETED";

const alternate = (entry: XmlElement): string => childrenNamed(entry, "link").find((link) => link.attributes.rel === "alternate")?.attributes.href ?? "";

/** The post a comment belongs to, by the post's entry id. */
const commentParent = (entry: XmlElement): string => childText(entry, "blogger:parent") || (firstChild(entry, "thr:in-reply-to")?.attributes.ref ?? "");

export function parseBlogger(source: string): Omit<ParsedExport, "source" | "packedImages"> {
  const root = parseXml(source);
  if (root.name !== "feed") throw new XmlError("This is not a Blogger export file. In Google Takeout, choose Blogger and use the feed.atom file of your blog.");
  const now = new Date().toISOString();
  const entries = childrenNamed(root, "entry");
  const comments = new Map<string, ImportedComment[]>();
  for (const entry of entries) {
    if (kindOf(entry) !== "comment" || isDraft(entry) || isDeleted(entry)) continue;
    const post = commentParent(entry);
    const author = firstChild(entry, "author");
    const list = comments.get(post) ?? [];
    list.push({ key: childText(entry, "id"), parentKey: childText(entry, "blogger:inReplyTo") || null, name: author ? childText(author, "name") : "", email: author ? childText(author, "email") : "", text: textOf(firstChild(entry, "content")), date: isoDate(childText(entry, "published"), now) });
    comments.set(post, list);
  }
  const authors = new Map<string, string>();
  const items: ImportedItem[] = entries.flatMap((entry) => {
    const kind = kindOf(entry);
    if ((kind !== "post" && kind !== "page") || isDeleted(entry)) return [];
    const link = alternate(entry);
    const filename = childText(entry, "blogger:filename");
    const path = filename || (link ? pathOf(link) : null);
    const authorName = childText(firstChild(entry, "author") ?? entry, "name");
    if (authorName) authors.set(authorName, authorName);
    const id = childText(entry, "id");
    const labels = childrenNamed(entry, "category").filter((category) => category.attributes.scheme !== KIND_SCHEME).map((category) => category.attributes.term ?? "").filter(Boolean);
    const slug = (path ?? "").split("/").pop()?.replace(/\.html$/, "") ?? "";
    return [{
      key: id,
      kind,
      title: textOf(firstChild(entry, "title")).trim(),
      html: textOf(firstChild(entry, "content")),
      excerpt: "",
      slug,
      status: isDraft(entry) ? "draft" : "published",
      date: isoDate(childText(entry, "published"), now),
      oldPaths: path ? [path] : [],
      categories: [],
      tags: [...new Set(labels)],
      authorKey: authorName || null,
      comments: kind === "post" ? (comments.get(id) ?? []) : [],
      baseUrl: link || null,
    } satisfies ImportedItem];
  });
  const feedLink = childrenNamed(root, "link").find((link) => link.attributes.rel === "alternate")?.attributes.href ?? "";
  return {
    oldOrigin: originOf(feedLink) ?? originOf(items.find((item) => item.baseUrl)?.baseUrl ?? ""),
    items,
    authors: [...authors.keys()].map((name) => ({ key: name, name, login: "" })),
    categories: [],
    skipped: [],
    imageBytes: {},
  };
}
