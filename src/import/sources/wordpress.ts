// WordPress's export file (WXR, from Tools › Export › All content): an RSS document whose channel
// holds the authors, categories and tags, and one <item> per post, page, attachment or other type.
// Posts and pages are imported; attachments only tell image sizes; menus, revisions and WordPress's
// own block and template types are left out silently; any other published type is listed as skipped.

import { type ImportedComment, type ImportedItem, type ParsedExport, isoDate, originOf, pathOf, type SkippedGroup } from "../model";
import { childText, childrenNamed, firstChild, parseXml, textOf, type XmlElement, XmlError } from "../xml";

/** Types WordPress itself makes that are not content anyone wrote as a post. */
const SILENT_TYPES = new Set(["attachment", "nav_menu_item", "revision", "custom_css", "customize_changeset", "oembed_cache", "user_request", "wp_block", "wp_template", "wp_template_part", "wp_global_styles", "wp_navigation", "wp_font_family", "wp_font_face"]);

const FILESIZE = /s:8:"filesize";i:(\d+);/;

function comments(item: XmlElement): ImportedComment[] {
  return childrenNamed(item, "wp:comment").flatMap((comment) => {
    // Only approved comments: spam, trash and the waiting ones stay behind, as the preview says.
    if (childText(comment, "wp:comment_approved") !== "1") return [];
    const type = childText(comment, "wp:comment_type");
    if (type === "pingback" || type === "trackback") return [];
    const parent = childText(comment, "wp:comment_parent");
    return [{
      key: childText(comment, "wp:comment_id"),
      parentKey: parent && parent !== "0" ? parent : null,
      name: childText(comment, "wp:comment_author"),
      email: childText(comment, "wp:comment_author_email"),
      text: textOf(firstChild(comment, "wp:comment_content")),
      date: isoDate(childText(comment, "wp:comment_date_gmt"), isoDate(childText(comment, "wp:comment_date"), new Date(0).toISOString())),
    }];
  });
}

function labels(item: XmlElement, domain: string): string[] {
  return unique(childrenNamed(item, "category").filter((category) => category.attributes.domain === domain).map((category) => textOf(category).trim()));
}

const unique = (names: string[]): string[] => [...new Set(names.filter(Boolean))];

function toItem(item: XmlElement, type: "post" | "page", now: string): ImportedItem {
  const link = childText(item, "link");
  // A link like /?p=212 (plain permalinks) cannot be redirected: the public site answers by path
  // alone, so such a post gets no redirect.
  const linkPath = link && !link.includes("?") ? pathOf(link) : null;
  const status = childText(item, "wp:status");
  // WordPress shows a password-protected post to those who know its password only; Kaku has no
  // passwords, so the post stays a draft rather than becoming public.
  const passwordProtected = status === "publish" && childText(item, "wp:post_password") !== "";
  const date = isoDate(childText(item, "wp:post_date_gmt"), isoDate(childText(item, "wp:post_date"), now));
  return {
    key: childText(item, "wp:post_id"),
    kind: type,
    title: textOf(firstChild(item, "title")).trim(),
    html: textOf(firstChild(item, "content:encoded")),
    excerpt: textOf(firstChild(item, "excerpt:encoded")).trim(),
    slug: decodeURIComponentSafe(childText(item, "wp:post_name")),
    status: status === "publish" && !passwordProtected ? "published" : "draft",
    ...(passwordProtected ? { drafted: "password" as const } : {}),
    date,
    oldPaths: linkPath && linkPath !== "/" ? [linkPath] : [],
    categories: labels(item, "category"),
    tags: labels(item, "post_tag"),
    authorKey: childText(item, "dc:creator") || null,
    comments: type === "post" ? comments(item) : [],
    baseUrl: link || null,
  };
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Reads a WXR file. Throws XmlError when it is not one. */
export function parseWordPress(source: string): Omit<ParsedExport, "source" | "packedImages"> {
  const root = parseXml(source);
  const channel = root.name === "rss" ? firstChild(root, "channel") : undefined;
  if (!channel || !firstChild(channel, "wp:wxr_version")) throw new XmlError("This is not a WordPress export file. In WordPress, open Tools › Export and download All content.");
  const now = new Date().toISOString();
  const items: ImportedItem[] = [];
  const skipped = new Map<string, SkippedGroup>();
  const imageBytes: Record<string, number> = {};
  for (const item of childrenNamed(channel, "item")) {
    const type = childText(item, "wp:post_type");
    const status = childText(item, "wp:status");
    if (type === "attachment") {
      const url = childText(item, "wp:attachment_url");
      const meta = childrenNamed(item, "wp:postmeta").find((entry) => childText(entry, "wp:meta_key") === "_wp_attachment_metadata");
      const size = FILESIZE.exec(meta ? childText(meta, "wp:meta_value") : "");
      if (url && size) imageBytes[url] = Number(size[1]);
      continue;
    }
    if (status === "trash" || status === "auto-draft" || status === "inherit") continue;
    if (type === "post" || type === "page") items.push(toItem(item, type, now));
    else if (!SILENT_TYPES.has(type) && status === "publish") {
      const group = skipped.get(type) ?? { type, titles: [], comments: 0 };
      group.titles.push({ title: textOf(firstChild(item, "title")).trim(), date: isoDate(childText(item, "wp:post_date_gmt"), now) });
      group.comments = (group.comments ?? 0) + comments(item).length;
      skipped.set(type, group);
    }
  }
  const oldOrigin = originOf(childText(channel, "wp:base_blog_url")) ?? originOf(childText(channel, "link"));
  return {
    oldOrigin,
    items,
    authors: childrenNamed(channel, "wp:author").map((author) => ({ key: childText(author, "wp:author_login"), name: childText(author, "wp:author_display_name") || childText(author, "wp:author_login"), login: childText(author, "wp:author_login") })),
    categories: childrenNamed(channel, "wp:category").map((category) => ({ name: childText(category, "wp:cat_name"), oldPath: `/category/${childText(category, "wp:category_nicename")}` })),
    skipped: [...skipped.values()],
    imageBytes,
  };
}
