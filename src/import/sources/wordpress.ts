// WordPress's export file (WXR, from Tools › Export › All content): an RSS document whose channel
// holds the authors, categories and tags, and one <item> per post, page, attachment or other type.
// Posts and pages are imported; attachments tell image sizes and, for page builders, which photo an id names; the main menu's
// links become the header menu; revisions and WordPress's own block and template types are left out silently; any other
// published type is listed as skipped.

import { type ImportedComment, type ImportedItem, type ImportedMenuLink, type ImportedTerm, type ParsedExport, isoDate, originOf, pathOf, type SkippedGroup } from "../model";
import { htmlToText } from "../to-body";
import { childText, childrenNamed, firstChild, parseXml, textOf, type XmlElement, XmlError } from "../xml";
import { ENTRY_LIMITS, IMPORT_LIMITS, MENU_LIMITS } from "../../config";
import { escapeHtml } from "../../lib/html";
import { ownValue } from "../../lib/own";
import { PAGE_BUILDER_META_KEYS, pageBuilderPage } from "./wordpress-page-builder";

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
      name: nameOf(childText(comment, "wp:comment_author")),
      email: childText(comment, "wp:comment_author_email"),
      text: textOf(firstChild(comment, "wp:comment_content")),
      date: isoDate(childText(comment, "wp:comment_date_gmt"), isoDate(childText(comment, "wp:comment_date"), new Date(0).toISOString())),
    }];
  });
}

function labels(item: XmlElement, domain: string): string[] {
  return unique(childrenNamed(item, "category").filter((category) => category.attributes.domain === domain).map((category) => nameOf(textOf(category))));
}

/** A title or name as text: WordPress keeps both as HTML, so "Food & drink" is stored as "Food &amp; drink". */
const nameOf = (html: string): string => htmlToText(html).replace(/\s+/g, " ");

const unique = (names: string[]): string[] => [...new Set(names.filter(Boolean))];

const metaValue = (item: XmlElement, key: string): string | null => {
  const entry = childrenNamed(item, "wp:postmeta").find((meta) => childText(meta, "wp:meta_key") === key);
  return entry ? childText(entry, "wp:meta_value") : null;
};

/**
 * A builder subtitle as an escaped excerpt no longer than an excerpt holds. The text is cut before
 * escaping, so a huge subtitle is never copied whole, then cut again after it, never inside an entity.
 */
function escapedExcerpt(subtitle: string): string {
  // A cut can fall between the two halves of a character such as an emoji; the lone half is dropped.
  const whole = (text: string): string => text.replace(/[\uD800-\uDBFF]$/, "");
  const escaped = escapeHtml(whole(subtitle.slice(0, ENTRY_LIMITS.excerptChars)));
  return escaped.length <= ENTRY_LIMITS.excerptChars ? escaped : whole(escaped.slice(0, ENTRY_LIMITS.excerptChars).replace(/&[^;]*$/, ""));
}

/** What is left of the builder HTML one export may produce in all, so many large pages cannot fill memory. */
interface BuilderBudget {
  charsLeft: number;
}

/**
 * A page's body. A page a page builder made has empty content and keeps its sections in post meta;
 * that page's body comes from the meta instead, so its photos and text are not lost.
 */
function pageBody(item: XmlElement, attachments: ReadonlyMap<string, string>, budget: BuilderBudget): { html: string; excerpt: string; photoWall?: true; unreadableSource?: true } {
  const html = textOf(firstChild(item, "content:encoded"));
  const excerpt = textOf(firstChild(item, "excerpt:encoded")).trim();
  if (html.trim()) return { html, excerpt };
  for (const key of PAGE_BUILDER_META_KEYS) {
    const value = metaValue(item, key);
    const page = value ? pageBuilderPage(value, attachments) : null;
    // The excerpt WordPress kept wins; the builder's subtitle fills it only when it is empty.
    if (page?.tooLarge || (page && page.html.length > budget.charsLeft)) return { html, excerpt, unreadableSource: true };
    if (!page) continue;
    budget.charsLeft -= page.html.length;
    return { html: page.html, excerpt: excerpt || escapedExcerpt(page.excerpt), ...(page.photoWall ? { photoWall: true as const } : {}) };
  }
  return { html, excerpt };
}

function toItem(item: XmlElement, type: "post" | "page", now: string, attachments: ReadonlyMap<string, string>, budget: BuilderBudget): ImportedItem {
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
    title: nameOf(textOf(firstChild(item, "title"))),
    ...pageBody(item, attachments, budget),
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

/** A link the old site made to itself as a path, keeping its query and fragment, such as /about/#team. */
function sameSitePath(address: string): string | null {
  try {
    const url = new URL(address);
    return `${url.pathname || "/"}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

interface MenuRow {
  key: string;
  parentKey: string;
  order: number;
  link: ImportedMenuLink;
}

/** What a menu item can point at, by the ids WordPress gives them. */
interface MenuTargets {
  items: readonly ImportedItem[];
  seqByKey: ReadonlyMap<string, number>;
  /** Categories and tags by termKey(). */
  terms: ReadonlyMap<string, ImportedTerm>;
  oldOrigin: string | null;
}

/** WordPress's name for each kind of term, as a menu item gives it. */
const TAXONOMIES: Readonly<Record<string, ImportedTerm["kind"]>> = { category: "category", post_tag: "tag" };

const termKey = (kind: ImportedTerm["kind"], id: string): string => `${kind}:${id}`;

/** The export's categories and tags, each by its id. */
function termsById(channel: XmlElement): Map<string, ImportedTerm> {
  const read = (kind: ImportedTerm["kind"], element: string, nameElement: string) =>
    childrenNamed(channel, element).map((term) => [termKey(kind, childText(term, "wp:term_id")), { kind, name: nameOf(childText(term, nameElement)) }] as const);
  return new Map([...read("category", "wp:category", "wp:cat_name"), ...read("tag", "wp:tag", "wp:tag_name")]);
}

/** One menu item as a link, or null when it points at something not imported. */
function menuRow(item: XmlElement, { items, seqByKey, terms, oldOrigin }: MenuTargets): MenuRow | null {
  const title = nameOf(textOf(firstChild(item, "title")));
  const type = metaValue(item, "_menu_item_type");
  let link: ImportedMenuLink | null = null;
  if (type === "post_type") {
    const seq = seqByKey.get(metaValue(item, "_menu_item_object_id") ?? "");
    // WordPress leaves the title empty when the link shows the page's own title.
    if (seq !== undefined) link = { label: title || items[seq]!.title, itemSeq: seq, url: null, children: [] };
  } else if (type === "custom") {
    const address = metaValue(item, "_menu_item_url")?.trim() ?? "";
    // A link the old site made to itself keeps only its path, so it points at this site once the import is done.
    const url = oldOrigin && originOf(address) === oldOrigin ? sameSitePath(address) : address;
    if (title && url) link = { label: title, itemSeq: null, url, children: [] };
  } else if (type === "taxonomy") {
    // A plugin's own taxonomy, such as product_cat, has no list here, so its link is left out.
    const kind = ownValue(TAXONOMIES, metaValue(item, "_menu_item_object") ?? "");
    const term = kind && terms.get(termKey(kind, metaValue(item, "_menu_item_object_id") ?? ""));
    if (term) link = { label: title || term.name, itemSeq: null, url: null, term, children: [] };
  }
  if (!link?.label) return null;
  return { key: childText(item, "wp:post_id"), parentKey: metaValue(item, "_menu_item_menu_item_parent") ?? "0", order: Number(childText(item, "wp:menu_order")) || 0, link };
}

/**
 * The main menu. A WordPress export names each item's menu but not which menu the theme shows, so the menu
 * with the most published links is taken. Kaku's menus nest one level: a deeper link goes under its top link.
 */
function mainMenu(menuItems: readonly XmlElement[], targets: MenuTargets): ImportedMenuLink[] {
  const menus = new Map<string, MenuRow[]>();
  for (const item of menuItems) {
    const menu = childrenNamed(item, "category").find((category) => category.attributes.domain === "nav_menu")?.attributes.nicename;
    const row = menu && childText(item, "wp:status") === "publish" ? menuRow(item, targets) : null;
    if (!menu || !row) continue;
    const rows = menus.get(menu) ?? [];
    menus.set(menu, rows);
    rows.push(row);
  }
  const rows = [...menus.values()].reduce<MenuRow[]>((most, rows) => (rows.length > most.length ? rows : most), []).sort((a, b) => a.order - b.order);
  // A malformed export can repeat a post id; the first row in menu order is the one kept. A row with no id
  // is kept too, though nothing can name it as a parent.
  const byKey = new Map<string, MenuRow>();
  const uniqueRows = rows.filter((row) => row.key === "" || (!byKey.has(row.key) && byKey.set(row.key, row)));
  // Kept per row, not per id, so rows with no id never share an answer.
  const topByRow = new Map<MenuRow, MenuRow>();
  const topOf = (row: MenuRow): MenuRow => {
    const path: MenuRow[] = [];
    const onPath = new Set<MenuRow>();
    let top = row;
    // A parent that was left out, or a loop, ends the walk: the link then stands at the top. Each row's
    // top is kept, so every row is walked once however deep the nesting.
    while (!topByRow.has(top) && byKey.has(top.parentKey) && !onPath.has(top)) {
      path.push(top);
      onPath.add(top);
      top = byKey.get(top.parentKey)!;
    }
    top = topByRow.get(top) ?? top;
    for (const passed of path) topByRow.set(passed, top);
    return top;
  };
  // A menu holds MENU_LIMITS.links links; nesting far more than that only costs time on a hostile file, so
  // the links kept are the first top links in menu order, then their children, up to ten menus' worth.
  const cap = MENU_LIMITS.links * 10;
  const tops = uniqueRows.filter((row) => topOf(row) === row).slice(0, cap);
  const kept = new Set(tops);
  let count = tops.length;
  for (const row of uniqueRows) {
    const top = topOf(row);
    if (top === row || !kept.has(top) || count >= cap) continue;
    top.link.children.push(row.link);
    count++;
  }
  return tops.map((row) => row.link);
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
  // Builder pages together may produce no more HTML than the largest export file holds.
  const builderBudget: BuilderBudget = { charsLeft: IMPORT_LIMITS.fileBytes };
  const skipped = new Map<string, SkippedGroup>();
  const imageBytes: Record<string, number> = {};
  // Page builders name photos by attachment id, and an attachment may come after the page that uses it.
  const menuItems: XmlElement[] = [];
  const attachments = new Map(childrenNamed(channel, "item").filter((item) => childText(item, "wp:post_type") === "attachment").map((item) => [childText(item, "wp:post_id"), childText(item, "wp:attachment_url")] as const).filter(([id, url]) => id && url));
  for (const item of childrenNamed(channel, "item")) {
    const type = childText(item, "wp:post_type");
    const status = childText(item, "wp:status");
    if (type === "attachment") {
      const url = childText(item, "wp:attachment_url");
      const size = FILESIZE.exec(metaValue(item, "_wp_attachment_metadata") ?? "");
      if (url && size) imageBytes[url] = Number(size[1]);
      continue;
    }
    if (type === "nav_menu_item") {
      menuItems.push(item);
      continue;
    }
    if (status === "trash" || status === "auto-draft" || status === "inherit") continue;
    if (type === "post" || type === "page") items.push(toItem(item, type, now, attachments, builderBudget));
    else if (!SILENT_TYPES.has(type) && status === "publish") {
      const group = skipped.get(type) ?? { type, titles: [], comments: 0 };
      group.titles.push({ title: nameOf(textOf(firstChild(item, "title"))), date: isoDate(childText(item, "wp:post_date_gmt"), now) });
      group.comments = (group.comments ?? 0) + comments(item).length;
      skipped.set(type, group);
    }
  }
  const oldOrigin = originOf(childText(channel, "wp:base_blog_url")) ?? originOf(childText(channel, "link"));
  return {
    oldOrigin,
    items,
    authors: childrenNamed(channel, "wp:author").map((author) => ({ key: childText(author, "wp:author_login"), name: nameOf(childText(author, "wp:author_display_name")) || childText(author, "wp:author_login"), login: childText(author, "wp:author_login") })),
    categories: childrenNamed(channel, "wp:category").map((category) => ({ name: nameOf(childText(category, "wp:cat_name")), oldPath: `/category/${childText(category, "wp:category_nicename")}` })),
    skipped: [...skipped.values()],
    menu: mainMenu(menuItems, { items, seqByKey: new Map(items.map((item, seq) => [item.key, seq] as const)), terms: termsById(channel), oldOrigin }),
    imageBytes,
  };
}
