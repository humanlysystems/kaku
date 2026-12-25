// Pages a WordPress page builder made keep their sections in post meta, not in the content. The import
// reads them from there, and once a photo-wall page's photos are copied it gathers them into galleries.

import { describe, expect, it } from "vitest";
import { settleImages } from "../src/import/images";
import { prepareExport, readExport } from "../src/import/prepare";
import { pageBuilderPage } from "../src/import/sources/wordpress-page-builder";
import { OLD_ORIGIN } from "./import-fixtures";

/** Writes shortcodes the way the builder stores them: attribute quotes as \&quot;, the whole value form-encoded. */
function builderMeta(shortcodes: string): string {
  return new URLSearchParams({ pt_sc_shortCodeText: shortcodes.replace(/"/g, "\\&quot;").replace(/\n/g, "{{ptsc-eol}}") }).toString();
}

const WALL = builderMeta(
  '[section_title ptsc_visible="1" title="Wildlife" subtitle="Animals in the wild, &amp; birds."][/section_title]' +
    '[photo_wall ptsc_visible="1"][photo_wall_item column_type="1" image_1_1="11" title_1_1="Egret" image_1_2="12" title_1_2="Lizard [rock]" image_2="" title_2=""][/photo_wall_item]' +
    '[photo_wall_item column_type="2" image_1_1="" title_1_1="" image_1_2="" title_1_2="" image_2="13" title_2="Hornbill"][/photo_wall_item]' +
    '[photo_wall_item ptsc_visible="0" image_2="14" title_2="Hidden"][/photo_wall_item][/photo_wall]',
);

const ATTACHMENTS = new Map([
  ["11", `${OLD_ORIGIN}/wp-content/uploads/egret.jpg`],
  ["12", `${OLD_ORIGIN}/wp-content/uploads/lizard.jpg`],
  ["13", `${OLD_ORIGIN}/wp-content/uploads/hornbill.jpg`],
  ["14", `${OLD_ORIGIN}/wp-content/uploads/hidden.jpg`],
]);

describe("page-builder pages", () => {
  it("keeps quotes and brackets inside a value, and leaves out everything in a hidden section", () => {
    const meta = builderMeta(
      '[mix_box ptsc_visible="0"][section_title title="Hidden" subtitle="Not this one"][/section_title][/mix_box]' +
        '[section_title title="Birds" subtitle="A &quot;quiet&quot; morning [at dawn]"][/section_title]' +
        '[photo_wall ptsc_visible="1"][photo_wall_item image_2="11" title_2="Egret [left]"][/photo_wall_item][/photo_wall]' +
        '[photo_wall ptsc_visible="0"][photo_wall ptsc_visible="0"][/photo_wall][photo_wall_item image_2="12" title_2="Says [/photo_wall]"][/photo_wall_item][photo_wall_item image_2="14" title_2="Hidden"][/photo_wall_item][/photo_wall]',
    );
    const page = pageBuilderPage(meta, ATTACHMENTS);
    expect(page?.excerpt).toBe('A "quiet" morning [at dawn]');
    expect(page?.html).toBe(`<figure><img src="${OLD_ORIGIN}/wp-content/uploads/egret.jpg" alt="Egret &#91;left&#93;"><figcaption>Egret &#91;left&#93;</figcaption></figure>`);
  });

  it("reads a text box to its own closing tag, not to one inside a quoted value", () => {
    const meta = builderMeta('[mix_box][mix_box_item]Before [label value="[/mix_box_item]"] after[/mix_box_item][/mix_box]');
    expect(pageBuilderPage(meta, ATTACHMENTS)?.html).toBe('<p>Before &#91;label value=&quot;&#91;/mix_box_item&#93;&quot;&#93; after</p>');
  });

  it("keeps a text box's own words around a box of the same kind inside it", () => {
    const meta = builderMeta("[mix_box][mix_box_item]Intro\n\n[mix_box_item]Deep[/mix_box_item]\n\nAfter[/mix_box_item][/mix_box]");
    expect(pageBuilderPage(meta, ATTACHMENTS)?.html).toBe("<p>Intro</p>\n<p>Deep</p>\n<p>After</p>");
  });

  it("hides a hidden section that closes after thousands of other tags", () => {
    const meta = builderMeta('[mix_box][mix_box_item]Shown[/mix_box_item][/mix_box][photo_wall ptsc_visible="0"][photo_wall_item image_2="14" title_2="Hidden"][/photo_wall_item]' + "[spacer]".repeat(6000) + "[/photo_wall]");
    expect(pageBuilderPage(meta, ATTACHMENTS)?.html).toBe("<p>Shown</p>");
  });

  it("does not read a page with more tags than any builder page holds", () => {
    expect(pageBuilderPage(builderMeta("[mix_box][mix_box_item]Shown[/mix_box_item][/mix_box]" + "[a]".repeat(60000)), ATTACHMENTS)).toEqual({ html: "", excerpt: "", photoWall: false, tooLarge: true });
  });

  it("reads a hostile page of unclosed and nested tags in one pass", () => {
    const unclosed = builderMeta("[mix_box]" + '[mix_box_item][photo_wall ptsc_visible="0"]'.repeat(20000));
    const started = Date.now();
    expect(pageBuilderPage(unclosed, ATTACHMENTS)).toBeNull();
    // Each text box shows only its own text, so deep nesting never copies the page once per tag.
    const nested = builderMeta(`[mix_box]${"[mix_box_item]".repeat(3000)}Deep${"[/mix_box_item]".repeat(3000)}[/mix_box]`);
    expect(pageBuilderPage(nested, ATTACHMENTS)?.html).toBe("<p>Deep</p>");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("keeps the subtitle of a page that has nothing else", () => {
    expect(pageBuilderPage(builderMeta('[section_title title="About" subtitle="Who takes these."][/section_title]'), ATTACHMENTS)).toEqual({ html: "", excerpt: "Who takes these.", photoWall: false });
  });

  it("reads a photo wall as an excerpt from the subtitle and one captioned figure per photo, in order, leaving hidden items out", () => {
    const page = pageBuilderPage(WALL, ATTACHMENTS);
    expect(page?.photoWall).toBe(true);
    expect(page?.excerpt).toBe("Animals in the wild, & birds.");
    expect(page?.html).toBe(
      [
        `<figure><img src="${OLD_ORIGIN}/wp-content/uploads/egret.jpg" alt="Egret"><figcaption>Egret</figcaption></figure>`,
        `<figure><img src="${OLD_ORIGIN}/wp-content/uploads/lizard.jpg" alt="Lizard &#91;rock&#93;"><figcaption>Lizard &#91;rock&#93;</figcaption></figure>`,
        `<figure><img src="${OLD_ORIGIN}/wp-content/uploads/hornbill.jpg" alt="Hornbill"><figcaption>Hornbill</figcaption></figure>`,
      ].join("\n"),
    );
  });

  it("reads slides as photos, a text box as paragraphs and a text list as one paragraph with its bold rows bold", () => {
    const slider = pageBuilderPage(builderMeta('[slider][slider_item item_img="11" item_title="The egret" item_intro="A long intro."][/slider_item][/slider]'), ATTACHMENTS);
    expect(slider).toEqual({ photoWall: true, excerpt: "", html: `<figure><img src="${OLD_ORIGIN}/wp-content/uploads/egret.jpg" alt="The egret"><figcaption>The egret</figcaption></figure>` });
    const rows = encodeURIComponent(JSON.stringify([[{ var: "text", value: "Contact" }, { var: "text_size", value: "normal-bold" }], [{ var: "text", value: "Our town" }, { var: "link", value: "" }], [{ var: "text", value: "A & B" }, { var: "text_size", value: "large-regular" }]]));
    const contact = pageBuilderPage(builderMeta(`[mix_box][mix_box_item item_title="Contact"]Write to me here.\n\nI reply within a week.[/mix_box_item][/mix_box][text_list][text_list_item text_data="${rows}"][/text_list_item][/text_list]`), ATTACHMENTS);
    expect(contact).toEqual({ photoWall: false, excerpt: "", html: "<p>Write to me here.</p>\n<p>I reply within a week.</p>\n<p><strong>Contact</strong><br>Our town<br>A &amp; B</p>" });
  });

  it("gives nothing for a value with no section it can show, or a photo whose attachment is not in the file", () => {
    expect(pageBuilderPage(builderMeta('[photo_wall_item image_2="99" title_2="Gone"][/photo_wall_item][unknown_box]'), ATTACHMENTS)).toBeNull();
    expect(pageBuilderPage("", ATTACHMENTS)).toBeNull();
  });

  it("reports a page whose photos would make it longer than the editor holds", () => {
    const long = new Map([["7", `https://oldsite.example/${"a".repeat(1000)}.jpg`]]);
    const item = '[photo_wall_item image_1_1="7" image_1_2="7" image_2="7"][/photo_wall_item]';
    expect(pageBuilderPage(builderMeta(`[photo_wall]${item.repeat(600)}[/photo_wall]`), long)).toMatchObject({ html: "", tooLarge: true });
  });

  it("reads a tag with a very long attribute text in one pass, and the box inside it", () => {
    const started = Date.now();
    const page = pageBuilderPage(builderMeta(`[mix_box ${"a".repeat(200_000)} title="T"][mix_box_item]Kept[/mix_box_item][/mix_box]`), ATTACHMENTS);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(page?.html).toContain("<p>Kept</p>");
  });

  it("keeps a builder section whose tag has a stray quote", () => {
    expect(pageBuilderPage(builderMeta('[mix_box title="oops][mix_box_item]Still here[/mix_box_item][/mix_box]'), ATTACHMENTS)?.html).toContain("<p>Still here</p>");
    expect(pageBuilderPage(builderMeta('[mix_box title="x][mix_box_item]Say " ok][/mix_box_item][/mix_box]'), ATTACHMENTS)?.html).toContain("<p>Say &quot; ok&#93;</p>");
  });

  it("reports a single text far longer than the editor holds before escaping it", () => {
    expect(pageBuilderPage(builderMeta(`[mix_box][mix_box_item]${"[".repeat(1_100_000)}[/mix_box_item][/mix_box]`), ATTACHMENTS)).toMatchObject({ tooLarge: true });
  });

  it("does not refuse a page just over the editor's length, leaving the exact check to the import", () => {
    const text = "word ".repeat(110_000);
    expect(pageBuilderPage(builderMeta(`[mix_box][mix_box_item]${text}[/mix_box_item][/mix_box]`), ATTACHMENTS)?.tooLarge).toBeUndefined();
  });

  it("reports builder pages that no longer fit the HTML budget of one export", async () => {
    const url = `${OLD_ORIGIN}/${"a".repeat(2000)}.jpg`;
    const item = '[photo_wall_item image_1_1="7" image_1_2="7" image_2="7"][/photo_wall_item]';
    const meta = builderMeta(`[photo_wall]${item.repeat(150)}[/photo_wall]`);
    const page = (index: number) => `<item><title>Wall ${index}</title><link>${OLD_ORIGIN}/wall-${index}/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>${100 + index}</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[wall-${index}]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type><wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${meta}]]></wp:meta_value></wp:postmeta></item>`;
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
${Array.from({ length: 30 }, (_, index) => page(index)).join("\n")}
  <item><title>Photo</title><wp:post_id>7</wp:post_id><wp:status>inherit</wp:status><wp:post_type>attachment</wp:post_type><wp:attachment_url>${url}</wp:attachment_url></item>
</channel></rss>`;
    const parsed = await readExport("wordpress", new TextEncoder().encode(wxr));
    const flags = parsed.items.map((item) => item.unreadableSource === true);
    expect(flags[0]).toBe(false);
    expect(flags.at(-1)).toBe(true);
    // Once the budget is spent every later page is reported, and none before it.
    expect(flags.indexOf(true)).toBeGreaterThan(20);
    expect(flags.slice(flags.indexOf(true)).every(Boolean)).toBe(true);
  });

  it("does not split a character in two when cutting a builder subtitle", async () => {
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Emoji</title><link>${OLD_ORIGIN}/emoji/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>41</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[emoji]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type>
    <wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${builderMeta(`[section_title subtitle="${"a".repeat(999)}🌿 more"][/section_title]`)}]]></wp:meta_value></wp:postmeta></item>
</channel></rss>`;
    const [item] = (await readExport("wordpress", new TextEncoder().encode(wxr))).items;
    expect(item?.excerpt).toBe("a".repeat(999));
  });

  it("cuts a builder subtitle to an excerpt's length", async () => {
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Long</title><link>${OLD_ORIGIN}/long/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>40</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[long]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type>
    <wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${builderMeta(`[section_title subtitle="${"&".repeat(300_000)}"][/section_title]`)}]]></wp:meta_value></wp:postmeta></item>
</channel></rss>`;
    const [item] = (await readExport("wordpress", new TextEncoder().encode(wxr))).items;
    expect(item?.excerpt.length).toBeLessThanOrEqual(1000);
    expect(item?.excerpt).toMatch(/^(&amp;)+$/);
  });

  it("converts a post heavy with markup whose text fits, however long its HTML", async () => {
    const block = `<!-- wp:paragraph {"style":{"spacing":{"margin":"0"}},"className":"${"x".repeat(200)}"} --><p class="${"y".repeat(200)}">Word.</p><!-- /wp:paragraph -->`;
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Marked up</title><link>${OLD_ORIGIN}/marked-up/</link><content:encoded><![CDATA[${block.repeat(5000)}]]></content:encoded><wp:post_id>41</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[marked-up]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>post</wp:post_type></item>
</channel></rss>`;
    const [item] = prepareExport(await readExport("wordpress", new TextEncoder().encode(wxr))).prepared.items;
    expect(item?.unreadable).toBe(false);
    expect(item?.body).toContain("Word.");
  });

  it("reports an item whose HTML is past the memory guard", async () => {
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Huge post</title><link>${OLD_ORIGIN}/huge-post/</link><content:encoded><![CDATA[<p>${"word ".repeat(2_100_000)}</p>]]></content:encoded><wp:post_id>40</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[huge-post]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>post</wp:post_type></item>
</channel></rss>`;
    const [item] = prepareExport(await readExport("wordpress", new TextEncoder().encode(wxr))).prepared.items;
    expect(item).toMatchObject({ body: "", unreadable: true });
  });

  it("keeps a page whose photo has a long address, and its photo", async () => {
    const wxr = (url: string) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Wall</title><link>${OLD_ORIGIN}/wall/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>40</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[wall]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type>
    <wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${builderMeta('[section_title subtitle="A wall."][/section_title][photo_wall][photo_wall_item image_2="7"][/photo_wall_item][/photo_wall]')}]]></wp:meta_value></wp:postmeta></item>
  <item><title>Photo</title><wp:post_id>7</wp:post_id><wp:status>inherit</wp:status><wp:post_type>attachment</wp:post_type><wp:attachment_url>${url}</wp:attachment_url></item>
</channel></rss>`;
    const itemOf = async (url: string) => prepareExport(await readExport("wordpress", new TextEncoder().encode(wxr(url)))).prepared.items[0];
    expect((await itemOf(`${OLD_ORIGIN}/photo.jpg`))?.images).toEqual([`${OLD_ORIGIN}/photo.jpg`]);
    const long = await itemOf(`${OLD_ORIGIN}/${"a".repeat(2100)}.jpg`);
    expect(long?.unreadable).toBe(false);
    expect(long?.images).toEqual([`${OLD_ORIGIN}/${"a".repeat(2100)}.jpg`]);
  });

  it("reports a page too large to read as unreadable instead of importing it blank without a word", async () => {
    const huge = builderMeta("[mix_box][mix_box_item]Shown[/mix_box_item][/mix_box]" + "[a]".repeat(60000));
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Huge</title><link>${OLD_ORIGIN}/huge/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>40</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[huge]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type>
    <wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${huge}]]></wp:meta_value></wp:postmeta></item>
</channel></rss>`;
    const [page] = prepareExport(await readExport("wordpress", new TextEncoder().encode(wxr))).prepared.items;
    expect(page).toMatchObject({ body: "", unreadable: true });
    expect(page).not.toHaveProperty("unreadableSource");
  });

  it("imports such a page from a WordPress export with its photos as images, marked as a photo wall", () => {
    const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel><title>Old site</title><link>${OLD_ORIGIN}</link><wp:wxr_version>1.2</wp:wxr_version>
  <item><title>Wildlife</title><link>${OLD_ORIGIN}/wildlife/</link><content:encoded><![CDATA[]]></content:encoded><wp:post_id>40</wp:post_id><wp:post_date_gmt>2024-01-05 10:00:00</wp:post_date_gmt><wp:post_name><![CDATA[wildlife]]></wp:post_name><wp:status>publish</wp:status><wp:post_type>page</wp:post_type>
    <wp:postmeta><wp:meta_key><![CDATA[_thena_meta_post_page]]></wp:meta_key><wp:meta_value><![CDATA[${WALL}]]></wp:meta_value></wp:postmeta></item>
  ${[...ATTACHMENTS].map(([id, url]) => `<item><title>Photo ${id}</title><wp:post_id>${id}</wp:post_id><wp:status>inherit</wp:status><wp:post_type>attachment</wp:post_type><wp:attachment_url>${url}</wp:attachment_url></item>`).join("\n  ")}
</channel></rss>`;
    const parsed = readExport("wordpress", new TextEncoder().encode(wxr));
    return parsed.then((found) => {
      const [page] = prepareExport(found).prepared.items;
      expect(page?.photoWall).toBe(true);
      expect(page?.excerpt).toBe("Animals in the wild, & birds.");
      expect(page?.unreadable).toBe(false);
      expect(page?.images).toEqual([...ATTACHMENTS.values()].slice(0, 3));
      const blocks = JSON.parse(page!.body).content as { type: string; attrs: { caption: string } }[];
      expect(blocks.map((block) => block.type)).toEqual(["image", "image", "image"]);
      // The shortcode pass that follows leaves a bracketed caption whole.
      expect(blocks[1]?.attrs.caption).toBe("Lizard [rock]");
    });
  });
});

describe("gathering photos into galleries", () => {
  const image = (src: string, caption: string) => ({ type: "image", attrs: { src, alt: caption, caption } });
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const body = (...content: object[]) => JSON.stringify({ type: "doc", content });

  it("gathers each run of copied photos into a gallery, and leaves text and photos still outside Media between runs", () => {
    const copies = new Map([["https://old.example/a.jpg", "/media/a.jpg"], ["https://old.example/b.jpg", "/media/b.jpg"], ["https://old.example/d.jpg", "/media/d.jpg"]]);
    const settled = settleImages(body(paragraph("Intro."), image("https://old.example/a.jpg", "A"), image("https://old.example/b.jpg", "B"), image("https://old.example/c.jpg", "C"), image("https://old.example/d.jpg", "D")), copies, { gatherGalleries: true });
    const blocks = JSON.parse(settled!).content as { type: string; attrs?: { images?: { src: string; caption: string }[] } }[];
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "gallery", "paragraph", "gallery"]);
    expect(blocks[1]?.attrs?.images).toEqual([{ src: "/media/a.jpg", alt: "A", caption: "A" }, { src: "/media/b.jpg", alt: "B", caption: "B" }]);
    expect(blocks[3]?.attrs?.images?.map((photo) => photo.src)).toEqual(["/media/d.jpg"]);
    // Settling again changes nothing, so the import saves nothing twice.
    expect(settleImages(settled!, copies, { gatherGalleries: true })).toBeNull();
  });

  it("adds a photo copied by Try again to the gallery beside it, and splits a run longer than a gallery holds", () => {
    const gallery = { type: "gallery", attrs: { layout: "grid", images: [{ src: "/media/a.jpg", alt: "A", caption: "A" }] } };
    const joined = JSON.parse(settleImages(body(gallery, image("/media/b.jpg", "B")), new Map(), { gatherGalleries: true })!).content;
    expect(joined).toHaveLength(1);
    expect(joined[0].attrs.images.map((photo: { src: string }) => photo.src)).toEqual(["/media/a.jpg", "/media/b.jpg"]);
    const many = Array.from({ length: 45 }, (_, index) => image(`/media/p${index}.jpg`, `P${index}`));
    const split = JSON.parse(settleImages(body(...many), new Map(), { gatherGalleries: true })!).content;
    expect(split.map((block: { attrs: { images: unknown[] } }) => block.attrs.images.length)).toEqual([40, 5]);
  });

  it("keeps a gallery someone set to another layout, and the photos beside it stay out of it", () => {
    const columns = { type: "gallery", attrs: { layout: "columns", images: [{ src: "/media/a.jpg", alt: "A", caption: "A" }] } };
    const content = JSON.parse(settleImages(body(columns, image("/media/b.jpg", "B")), new Map(), { gatherGalleries: true })!).content;
    expect(content[0]).toEqual(columns);
    expect(content[1].attrs).toMatchObject({ layout: "grid", images: [{ src: "/media/b.jpg" }] });
  });

  it("drops a menu link to an item past the item limit and keeps its children", () => {
    const { prepared } = prepareExport({ source: "wordpress", oldOrigin: null, items: [], authors: [], categories: [], skipped: [], imageBytes: {}, packedImages: new Map(), menu: [{ label: "Gone", itemSeq: 3, url: null, children: [{ label: "Kept", itemSeq: null, url: "/kept", children: [] }] }] });
    expect(prepared.menu).toEqual([{ label: "Kept", itemSeq: null, url: "/kept", children: [] }]);
  });

  it("leaves photos as they are on a page that was not a photo wall", () => {
    expect(settleImages(body(image("/media/a.jpg", "A"), image("/media/b.jpg", "B")), new Map())).toBeNull();
  });
});
