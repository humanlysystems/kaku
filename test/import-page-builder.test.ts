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
