// What an import keeps back and how it reads its bodies: password-protected and members-only posts
// come in as drafts, Ghost's site address is read from its export, nested lists keep their nesting,
// and an image not in Media never stays in a body as an outside address.

import { describe, expect, it } from "vitest";
import { settleImages } from "../src/import/images";
import { parseHtml } from "../src/import/html";
import { prepareExport, readExport } from "../src/import/prepare";
import { parseGhost } from "../src/import/sources/ghost";
import { parseWordPress } from "../src/import/sources/wordpress";
import { GHOST, OLD_ORIGIN, WXR } from "./import-fixtures";

/** The Ghost fixture with each post's fields laid over, and the export's settings rows. */
function ghostWith(posts: Record<string, unknown>[], settings: { key: string; value: string }[] = []): string {
  const parsed = JSON.parse(GHOST) as { db: { data: { posts: Record<string, unknown>[]; settings?: unknown[] } }[] };
  const data = parsed.db[0]!.data;
  data.posts = data.posts.map((post, index) => ({ ...post, ...(posts[index] ?? {}) }));
  data.settings = settings;
  return JSON.stringify(parsed);
}

interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

const nodesOf = (body: string, type: string): JsonNode[] => {
  const found: JsonNode[] = [];
  const walk = (node: JsonNode) => {
    if (node.type === type) found.push(node);
    node.content?.forEach(walk);
  };
  walk(JSON.parse(body) as JsonNode);
  return found;
};

describe("items kept back on the old site", () => {
  it("imports a password-protected WordPress post or page as a draft, saying why", () => {
    const protectedPage = WXR.replace("<wp:post_name><![CDATA[about]]></wp:post_name>", "<wp:post_name><![CDATA[about]]></wp:post_name>\n    <wp:post_password><![CDATA[letmein]]></wp:post_password>");
    const page = parseWordPress(protectedPage).items.find((item) => item.kind === "page")!;
    expect(page).toMatchObject({ status: "draft", drafted: "password" });
    // A post without a password is published as before.
    expect(parseWordPress(protectedPage).items[0]).toMatchObject({ status: "published" });
    expect(parseWordPress(protectedPage).items[0]?.drafted).toBeUndefined();
  });

  it("imports a members-only, paid or tier Ghost post as a draft, saying why", () => {
    for (const visibility of ["members", "paid", "tiers"]) {
      expect(parseGhost(ghostWith([{ visibility }])).items[0]).toMatchObject({ status: "draft", drafted: "members" });
    }
    expect(parseGhost(ghostWith([{ visibility: "public" }])).items[0]).toMatchObject({ status: "published" });
  });
});

describe("Ghost's site address", () => {
  it("is read from the export's url setting, so __GHOST_URL__ images point at the old site", async () => {
    const parsed = parseGhost(ghostWith([], [{ key: "url", value: "https://oldghost.example/" }]));
    expect(parsed.oldOrigin).toBe("https://oldghost.example");
    const { prepared } = prepareExport({ ...parsed, source: "ghost", packedImages: new Map() });
    expect(prepared.items[0]?.images).toEqual(["https://oldghost.example/content/images/a.jpg"]);
  });

  it("without one, keeps no placeholder in links, and the images are settled as not in Media", async () => {
    const html = '<p><a href="__GHOST_URL__/about/">About</a></p><img src="__GHOST_URL__/content/images/a.jpg" alt="Grass">';
    const parsed = await readExport("ghost", new TextEncoder().encode(ghostWith([{ html }])));
    expect(parsed.oldOrigin).toBeNull();
    const item = prepareExport(parsed).prepared.items[0]!;
    expect(JSON.stringify(nodesOf(item.body, "text").flatMap((node) => node.marks ?? []))).toContain('"href":"/about/"');
    const settled = settleImages(item.body, new Map())!;
    expect(settled).not.toContain("__GHOST_URL__");
    expect(nodesOf(settled, "image")).toEqual([]);
    expect(nodesOf(settled, "paragraph").at(-1)).toEqual({ type: "paragraph", content: [{ type: "text", text: "Grass" }] });
  });
});

describe("images not in Media", () => {
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }, { type: "image", attrs: { src: `${OLD_ORIGIN}/a.jpg`, alt: "A shed", caption: "" } }, { type: "image", attrs: { src: `${OLD_ORIGIN}/b.jpg`, alt: "", caption: "" } }] });

  it("become a paragraph with the description, linked to the original, and come back once copied", () => {
    const settled = settleImages(body, new Map([[`${OLD_ORIGIN}/b.jpg`, "/media/b.jpg"]]))!;
    const [, shed, copied] = (JSON.parse(settled) as JsonNode).content!;
    expect(shed).toEqual({ type: "paragraph", content: [{ type: "text", text: "A shed", marks: [{ type: "link", attrs: { href: `${OLD_ORIGIN}/a.jpg` } }, { type: "image_stand_in", attrs: { image: { src: `${OLD_ORIGIN}/a.jpg`, alt: "A shed", caption: "" } } }] }] });
    expect(copied).toMatchObject({ type: "image", attrs: { src: "/media/b.jpg" } });
    // Try again: the copy now exists, so the paragraph is the image again, pointing at Media.
    const again = settleImages(settled, new Map([[`${OLD_ORIGIN}/a.jpg`, "/media/a.jpg"]]))!;
    expect((JSON.parse(again) as JsonNode).content![1]).toMatchObject({ type: "image", attrs: { src: "/media/a.jpg", alt: "A shed" } });
  });

  it("leave a paragraph that only links to a copied image alone", () => {
    // A "Download original" link to the same file the import copies is the author's, not a stand-in.
    const download = { type: "paragraph", content: [{ type: "text", text: "Download original", marks: [{ type: "link", attrs: { href: `${OLD_ORIGIN}/a.jpg` } }] }] };
    const linked = JSON.stringify({ type: "doc", content: [download, { type: "image", attrs: { src: `${OLD_ORIGIN}/a.jpg`, alt: "A shed", caption: "" } }] });
    const settled = settleImages(linked, new Map([[`${OLD_ORIGIN}/a.jpg`, "/media/a.jpg"]]))!;
    expect((JSON.parse(settled) as JsonNode).content).toEqual([download, { type: "image", attrs: { src: "/media/a.jpg", alt: "A shed", caption: "" } }]);
    // Nor does a bare link whose text is the address become an image.
    const bare = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `${OLD_ORIGIN}/a.jpg`, marks: [{ type: "link", attrs: { href: `${OLD_ORIGIN}/a.jpg` } }] }] }] });
    expect(settleImages(bare, new Map([[`${OLD_ORIGIN}/a.jpg`, "/media/a.jpg"]]))).toBeNull();
  });

  it("keep the caption beside the description, and get it back once copied", () => {
    const captioned = JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: `${OLD_ORIGIN}/c.jpg`, alt: "A gate", caption: "The north field, 1998" } }, { type: "image", attrs: { src: "zip:media/d.png", alt: "", caption: "Only a caption" } }] });
    const settled = settleImages(captioned, new Map())!;
    const [gate, packed] = (JSON.parse(settled) as JsonNode).content!;
    expect(gate?.content?.[0]?.text).toBe("A gate. The north field, 1998");
    expect(packed?.content?.[0]?.text).toBe("Only a caption");
    const again = settleImages(settled, new Map([[`${OLD_ORIGIN}/c.jpg`, "/media/c.jpg"], ["zip:media/d.png", "/media/d.png"]]))!;
    expect((JSON.parse(again) as JsonNode).content).toEqual([
      { type: "image", attrs: { src: "/media/c.jpg", alt: "A gate", caption: "The north field, 1998" } },
      { type: "image", attrs: { src: "/media/d.png", alt: "", caption: "Only a caption" } },
    ]);
  });

  it("stay as the author left them once their words are changed", () => {
    const settled = settleImages(body, new Map())!;
    const edited = settled.replace('"text":"A shed"', '"text":"A shed, now gone"');
    expect(settleImages(edited, new Map([[`${OLD_ORIGIN}/a.jpg`, "/media/a.jpg"]]))).toBeNull();
  });

  it("leave a body with only Media images alone", () => {
    expect(settleImages(JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src: "/media/x.png", alt: "", caption: "" } }] }), new Map())).toBeNull();
  });
});

describe("the HTML reader", () => {
  it("keeps a nested list inside its item instead of flattening it", () => {
    const [list] = parseHtml("<ul><li>One<ul><li>One a<li>One b</ul><li>Two</ul>");
    const outer = (list as { children: { tag: string; children: unknown[] }[] }).children;
    expect(outer.map((item) => item.tag)).toEqual(["li", "li"]);
    const inner = (outer[0]!.children as { tag?: string; children?: { tag: string }[] }[]).find((child) => child.tag === "ul");
    expect(inner?.children?.map((item) => item.tag)).toEqual(["li", "li"]);
  });
});
