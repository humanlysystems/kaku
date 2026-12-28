// Each source's parser reads its own export layout into the shared model.

import { describe, expect, it } from "vitest";
import { prepareExport, readExport } from "../src/import/prepare";
import { parseBlogger } from "../src/import/sources/blogger";
import { parseGhost } from "../src/import/sources/ghost";
import { zipPath } from "../src/import/sources/packed";
import { parseCsv } from "../src/import/sources/substack";
import { parseWordPress } from "../src/import/sources/wordpress";
import { BLOGGER, GHOST, OLD_ORIGIN, PIXEL_PNG, storedZip, SUBSTACK_CSV, WXR } from "./import-fixtures";

describe("WordPress", () => {
  const parsed = parseWordPress(WXR);

  it("reads posts and pages, their state, dates, old addresses, categories and tags", () => {
    expect(parsed.oldOrigin).toBe(OLD_ORIGIN);
    const [post, draft, page] = parsed.items;
    expect(post).toMatchObject({ kind: "post", status: "published", slug: "notes-on-slow-mornings", date: "2024-03-18T07:30:00.000Z", oldPaths: ["/2024/03/18/notes-on-slow-mornings/"], categories: ["Travel"], tags: ["Tea"], authorKey: "alex" });
    // A plain permalink (/?p=300) is no path the site can redirect.
    expect(draft).toMatchObject({ status: "draft", oldPaths: [] });
    expect(page).toMatchObject({ kind: "page", oldPaths: ["/about/"] });
  });

  it("keeps approved comments with their replies and leaves spam behind", () => {
    expect(parsed.items[0]?.comments.map((comment) => [comment.key, comment.parentKey])).toEqual([["1", null], ["2", "1"]]);
  });

  it("lists published items of other types as skipped and reads image sizes from attachments", () => {
    expect(parsed.skipped).toEqual([{ type: "recipe", titles: [{ title: "Winter soup", date: "2025-01-09T09:00:00.000Z" }], comments: 0 }]);
    expect(parsed.imageBytes[`${OLD_ORIGIN}/wp-content/uploads/2024/03/window.jpg`]).toBe(123456);
    expect(parsed.categories).toEqual([{ name: "Travel", oldPath: "/category/travel" }]);
  });

  it("reads at most ten menus' worth of links from a menu, however many the file holds", () => {
    const link = (index: number) => `<item><title>Link ${index}</title><wp:post_id>${9000 + index}</wp:post_id><wp:menu_order>${1000 - index}</wp:menu_order><wp:status>publish</wp:status><wp:post_type>nav_menu_item</wp:post_type><category domain="nav_menu" nicename="main"><![CDATA[main]]></category><wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[https://elsewhere.example/${index}]]></wp:meta_value></wp:postmeta></item>`;
    const many = WXR.replace("</channel>", `${Array.from({ length: 1000 }, (_, index) => link(index)).join("")}</channel>`);
    const menu = parseWordPress(many).menu ?? [];
    expect(menu.reduce((count, top) => count + 1 + top.children.length, 0)).toBe(400);
    // The links kept are the first in menu order, not the first in the file.
    const labels = menu.flatMap((top) => [top.label, ...top.children.map((child) => child.label)]);
    expect(labels).toContain("Link 999");
    expect(labels).not.toContain("Link 0");
  });

  it("keeps each menu link once when a malformed export repeats its id", () => {
    const link = (title: string, id: number, order: number, parent: number) => `<item><title>${title}</title><wp:post_id>${id}</wp:post_id><wp:menu_order>${order}</wp:menu_order><wp:status>publish</wp:status><wp:post_type>nav_menu_item</wp:post_type><category domain="nav_menu" nicename="main"><![CDATA[main]]></category><wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[${parent}]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[https://elsewhere.example/${title}]]></wp:meta_value></wp:postmeta></item>`;
    const links = [link("A", 9001, 1, 0), link("B", 9002, 2, 9001), link("Again", 9002, 3, 0), link("C", 9003, 4, 0), link("D", 9004, 5, 0), link("E", 9005, 6, 0), link("F", 9006, 7, 0)];
    const menu = parseWordPress(WXR.replace("</channel>", `${links.join("")}</channel>`)).menu ?? [];
    const labels = menu.flatMap((top) => [top.label, ...top.children.map((child) => child.label)]);
    expect(labels.filter((label) => label === "B" || label === "Again")).toHaveLength(1);
    expect(menu.find((top) => top.label === "A")?.children.map((child) => child.label)).toEqual(["B"]);
  });

  it("keeps every menu link that has no id", () => {
    const link = (title: string, order: number) => `<item><title>${title}</title><wp:menu_order>${order}</wp:menu_order><wp:status>publish</wp:status><wp:post_type>nav_menu_item</wp:post_type><category domain="nav_menu" nicename="main"><![CDATA[main]]></category><wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[https://elsewhere.example/${title}]]></wp:meta_value></wp:postmeta></item>`;
    const links = ["P", "Q", "R", "S", "T", "U", "V"].map((title, index) => link(title, index + 1));
    const menu = parseWordPress(WXR.replace("</channel>", `${links.join("")}</channel>`)).menu ?? [];
    expect(menu.map((top) => top.label)).toEqual(expect.arrayContaining(["P", "Q", "R", "S", "T", "U", "V"]));
  });

  it("reads the menu with the most links as the main menu, nesting a child under its parent", () => {
    // A link that shows the page's own title has an empty title in the export. A link to a
    // plugin's own list, a menu item still in draft and the smaller menu are left out.
    expect(parsed.menu).toEqual([
      { label: "Home", itemSeq: null, url: "/", children: [] },
      { label: "About", itemSeq: 2, url: null, children: [{ label: "Shop", itemSeq: null, url: "https://elsewhere.example/shop", children: [] }] },
      { label: "Draft link", itemSeq: 1, url: null, children: [{ label: "Notes", itemSeq: null, url: "/notes/?view=all#latest", children: [] }] },
      { label: "Travel", itemSeq: null, url: null, term: { kind: "category", name: "Travel" }, children: [] },
      { label: "Tea", itemSeq: null, url: null, term: { kind: "tag", name: "Tea" }, children: [] },
      { label: "Never used", itemSeq: null, url: null, term: { kind: "tag", name: "Unused" }, children: [] },
    ]);
  });

  it("reads titles and names as the text WordPress shows, not as the HTML it stores", () => {
    const stored = WXR.replaceAll("[CDATA[Travel]]", "[CDATA[Food &amp; Drink]]").replaceAll("[CDATA[Tea]]", "[CDATA[R&amp;B]]").replaceAll("[CDATA[Alex Writer]]", "[CDATA[Alex &amp; Sam]]").replace("<title>Notes on slow mornings</title>", "<title><![CDATA[Salt &amp; <em>stone</em> &lt;3]]></title>");
    const { items, categories, authors, menu } = parseWordPress(stored);
    expect(items[0]).toMatchObject({ title: "Salt & stone <3", categories: ["Food & Drink"], tags: ["R&B"] });
    expect([categories[0]?.name, authors[0]?.name, menu?.find((link) => link.term?.kind === "tag")?.label]).toEqual(["Food & Drink", "Alex & Sam", "R&B"]);
  });

  it("refuses a file that is not a WordPress export", () => expect(() => parseWordPress("<rss><channel/></rss>")).toThrow(/not a WordPress export/));
});

describe("Ghost", () => {
  it("reads posts, pages, tags in order and authors", () => {
    const parsed = parseGhost(GHOST);
    expect(parsed.items.map((item) => [item.kind, item.status, item.slug])).toEqual([["post", "published", "field-notes"], ["page", "draft", "colophon"]]);
    expect(parsed.items[0]).toMatchObject({ tags: ["Walks"], authorKey: "u1", date: "2023-05-01T08:00:00.000Z", oldPaths: ["/field-notes"] });
    expect(parsed.authors).toEqual([{ key: "u1", name: "Sam Example", login: "sam" }]);
  });

  it("refuses JSON that is not a Ghost export", () => expect(() => parseGhost('{"posts":[]}')).toThrow(/not a Ghost export/));
});

describe("Blogger", () => {
  it("reads live posts with labels and comments, and leaves deleted ones out", () => {
    const parsed = parseBlogger(BLOGGER);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({ title: "Rain again", tags: ["Weather"], oldPaths: ["/2022/10/rain-again.html"], slug: "rain-again", status: "published" });
    expect(parsed.items[0]?.comments.map((comment) => comment.name)).toEqual(["Neighbour"]);
    expect(parsed.oldOrigin).toBe("https://oldblog.example");
  });
});

describe("zip exports", () => {
  it("reads Substack's posts.csv and post files, with podcasts skipped", async () => {
    const zip = storedZip({ "posts.csv": SUBSTACK_CSV, "posts/101.first-letter.html": "<p>Hello, readers.</p>" });
    const parsed = await readExport("substack", zip);
    expect(parsed.items.map((item) => [item.title, item.slug, item.oldPaths[0]])).toEqual([["First letter, hello", "first-letter", "/p/first-letter"]]);
    expect(parsed.items[0]?.html).toBe("<p>Hello, readers.</p>");
    expect(parsed.skipped.map((group) => group.type)).toEqual(["podcast"]);
  });

  it("reads Medium's stories and drafts", async () => {
    const story = '<html><body><h1 class="p-name">Slow work</h1><section class="e-content"><h3>Slow work</h3><p>Words.</p></section><time class="dt-published" datetime="2021-06-01T10:00:00.000Z"></time><a class="p-canonical" href="https://medium.example/@me/slow-work-1a2b3c4d5e6f">x</a></body></html>';
    const parsed = await readExport("medium", storedZip({ "posts/2021-06-01_Slow-work-1a2b3c4d5e6f.html": story, "posts/draft_Later-0f0f0f0f0f0f.html": '<h1 class="p-name">Later</h1><section class="e-content"><p>Soon.</p></section>' }));
    expect(parsed.items.map((item) => [item.title, item.status, item.slug])).toEqual([["Slow work", "published", "slow-work"], ["Later", "draft", ""]]);
    expect(parsed.items[0]?.html).toBe("<p>Words.</p>");
  });

  it("reads Tumblr's post files with their pictures from the zip", async () => {
    const post = '<html><body><h1>Harbour</h1><p>Boats.</p><img src="../../media/1.png"><div id="footer"><span id="timestamp">April 3rd, 2021 2:15pm</span><span class="tag">#sea</span></div></body></html>';
    const parsed = await readExport("tumblr", storedZip({ "posts/html/123.html": post, "media/1.png": PIXEL_PNG }));
    expect(parsed.items[0]).toMatchObject({ title: "Harbour", tags: ["sea"], oldPaths: ["/post/123"] });
    expect([...parsed.packedImages.keys()]).toEqual(["zip:media/1.png"]);
  });

  it("uploads no picture from a post whose body is too long to keep", async () => {
    const post = `<html><body><h1>Long</h1><p>${"word ".repeat(120_000)}</p><img src="../../media/1.png"><div id="footer"><span id="timestamp">April 3rd, 2021 2:15pm</span></div></body></html>`;
    const { prepared, packed } = prepareExport(await readExport("tumblr", storedZip({ "posts/html/124.html": post, "media/1.png": PIXEL_PNG })));
    expect(prepared.items[0]).toMatchObject({ body: "", images: [], unreadable: true });
    expect(packed.size).toBe(0);
  });

  it("never reads a path that climbs out of the zip", () => {
    expect(zipPath("posts/html/1.html", "../../media/a.png")).toBe("media/a.png");
    expect(zipPath("posts/1.html", "../../../etc/passwd")).toBeNull();
    expect(zipPath("posts/1.html", "/etc/passwd")).toBeNull();
    expect(zipPath("posts/1.html", "https://x.example/a.png")).toBeNull();
  });

  it("reads quoted CSV fields with commas, quotes and line breaks", () => {
    expect(parseCsv('a,b\n"x, ""y""","line\nbreak"\n')).toEqual([{ a: 'x, "y"', b: "line\nbreak" }]);
  });
});
