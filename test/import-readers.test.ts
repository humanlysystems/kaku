// The import's own readers: XML that refuses declarations and caps depth, the tolerant HTML reader,
// and HTML turned into the editor's document with nothing the editor could not hold.

import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS } from "../src/config";
import { decodeHtml, parseHtml, htmlText } from "../src/import/html";
import { ownValue, setOwn } from "../src/lib/own";
import { wordpressShortcodes } from "../src/import/prepare";
import { htmlToBody, htmlToText } from "../src/import/to-body";
import { childText, decodeEntities, parseXml, textOf, XmlError } from "../src/import/xml";

interface Doc {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Doc[];
}

const keep = (address: string): string | null => (address.startsWith("javascript:") ? null : new URL(address, "https://oldsite.example/").href);
const convert = (html: string, newlines: "wordpress" | "html" = "html"): { doc: Doc; images: string[] } => {
  const { body, images } = htmlToBody(html, { newlines, resolve: keep });
  return { doc: body ? (JSON.parse(body) as Doc) : { type: "doc", content: [] }, images };
};
const types = (doc: Doc): string[] => (doc.content ?? []).map((node) => node.type);

describe("XML reader", () => {
  it("refuses a DOCTYPE and entity declarations", () => {
    expect(() => parseXml('<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaa">]><rss>&a;</rss>')).toThrow(XmlError);
    expect(() => parseXml("<!DOCTYPE rss><rss/>")).toThrow(XmlError);
  });

  it("reads only the five named entities and numeric references", () => {
    expect(decodeEntities("&lt;&gt;&amp;&quot;&apos;&#65;&#x42;")).toBe("<>&\"'AB");
    expect(() => decodeEntities("&nbsp;")).toThrow(XmlError);
    expect(decodeEntities("&#x110000;")).toBe("\uFFFD");
    // Names every object has are not entities, in XML or HTML.
    expect(() => decodeEntities("&constructor;")).toThrow(XmlError);
    expect(decodeHtml("&constructor; &toString; &amp;")).toBe("&constructor; &toString; &");
  });

  it("keeps import choices named like built-in object properties as their own keys", () => {
    const record: Record<string, string> = {};
    setOwn(record, "__proto__", "/blog");
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
    expect(ownValue(record, "__proto__")).toBe("/blog");
    expect(ownValue(record, "constructor")).toBeUndefined();
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });

  it("caps how deep elements nest", () => {
    const deep = "<a>".repeat(IMPORT_LIMITS.xmlDepth + 1) + "</a>".repeat(IMPORT_LIMITS.xmlDepth + 1);
    expect(() => parseXml(deep)).toThrow(XmlError);
  });

  it("reads CDATA, skips comments and processing instructions, and keeps prefixed names exact", () => {
    const root = parseXml('<?xml version="1.0"?><rss><!-- note --><item><content:encoded><![CDATA[<p>Hi & bye</p>]]></content:encoded><atom:link href="x"/><link>https://a.example/</link></item></rss>');
    const item = root.children.find((child) => typeof child !== "string" && child.name === "item");
    if (!item || typeof item === "string") throw new Error("no item");
    expect(childText(item, "content:encoded")).toBe("<p>Hi & bye</p>");
    expect(childText(item, "link")).toBe("https://a.example/");
  });

  it("refuses unclosed and mismatched elements", () => {
    expect(() => parseXml("<rss><item></rss>")).toThrow(XmlError);
    expect(() => parseXml("<rss>")).toThrow(XmlError);
  });

  it("reads text split by CDATA as one", () => expect(textOf(parseXml("<t>a<![CDATA[b]]>c</t>"))).toBe("abc"));
});

describe("HTML reader", () => {
  it("drops scripts, styles and forms whole, and survives unclosed tags", () => {
    const nodes = parseHtml("<p>One<script>alert(1)</script><style>p{}</style><form><input></form><b>two");
    expect(nodes.map(htmlText).join("")).toBe("Onetwo");
  });

  it("reads a tag with no closing bracket as text and stops", () => expect(parseHtml("a <b").map(htmlText).join("")).toBe("a <b"));

  it("flattens nesting past its depth cap instead of recursing", () => {
    const nodes = parseHtml("<div>".repeat(IMPORT_LIMITS.htmlDepth * 4) + "deep");
    expect(nodes.map(htmlText).join("")).toBe("deep");
  });
});

describe("HTML to the editor's document", () => {
  it("maps headings to the two sizes and keeps lists, quotes, code and tables", () => {
    const { doc } = convert("<h1>A</h1><h4>B</h4><ul><li>one</li><li><p>two</p></li></ul><blockquote>q</blockquote><pre>x  y</pre><table><tr><th>H</th></tr><tr><td>C</td></tr></table><hr>");
    expect(types(doc)).toEqual(["heading", "heading", "bullet_list", "blockquote", "code_block", "table", "horizontal_rule"]);
    expect(doc.content?.[0]?.attrs?.level).toBe(2);
    expect(doc.content?.[1]?.attrs?.level).toBe(3);
    expect(doc.content?.[4]?.content?.[0]?.text).toBe("x  y");
  });

  it("keeps the language a pre or its code element names", () => {
    const { doc } = convert('<pre class="lang-ts">a</pre><pre><code class="language-rs">b</code></pre><pre><code class="language-cobol">c</code></pre>');
    expect(doc.content?.map((block) => block.attrs?.language)).toEqual(["typescript", "rust", ""]);
  });

  it("keeps safe links and marks, and drops script addresses and unknown attributes", () => {
    const { doc } = convert('<p><a href="javascript:alert(1)">bad</a> <a href="/about" onclick="x()">good</a> <strong>b</strong> <em>i</em></p>');
    const text = doc.content?.[0]?.content ?? [];
    expect(text.find((node) => node.text === "bad")?.marks ?? []).toEqual([]);
    expect(text.find((node) => node.text === "good")?.marks?.[0]).toEqual({ type: "link", attrs: { href: "https://oldsite.example/about" } });
    expect(text.find((node) => node.text === "b")?.marks?.[0]?.type).toBe("strong");
  });

  it("lifts images out of paragraphs, keeps captions, and lists every image address", () => {
    const { doc, images } = convert('<p>Before <img src="/a.jpg" alt="A"> after</p><figure><img src="b.png"><figcaption>Cap</figcaption></figure>');
    expect(types(doc)).toEqual(["paragraph", "image", "image"]);
    expect(doc.content?.[2]?.attrs).toMatchObject({ src: "https://oldsite.example/b.png", caption: "Cap" });
    expect(images).toEqual(["https://oldsite.example/a.jpg", "https://oldsite.example/b.png"]);
  });

  it("turns YouTube players and lone video links into embeds", () => {
    const { doc } = convert('<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe><p>https://vimeo.com/76979871</p>');
    expect(types(doc)).toEqual(["embed", "embed"]);
  });

  it("reads WordPress's blank lines as paragraphs and single newlines as line breaks", () => {
    const { doc } = convert("First line\nsecond line\n\nNext paragraph", "wordpress");
    expect(types(doc)).toEqual(["paragraph", "paragraph"]);
    expect(doc.content?.[0]?.content?.some((node) => node.type === "hard_break")).toBe(true);
  });

  it("gives an empty body for HTML with no text", () => expect(htmlToBody("<script>x</script>", { newlines: "html", resolve: keep }).body).toBe(""));

  it("reads comment HTML as plain text", () => expect(htmlToText("<p>Hi <b>there</b></p><p>Two</p>")).toBe("Hi there\n\nTwo"));
});

describe("WordPress shortcodes", () => {
  it("turns captions into figures, embeds into addresses, and removes the rest", () => {
    const captioned = wordpressShortcodes('[caption id="a" width="300"]<img src="/x.jpg"> A view[/caption]');
    expect(captioned).toEqual({ html: '<figure><img src="/x.jpg"><figcaption>A view</figcaption></figure>', changed: false });
    const removed = wordpressShortcodes('Write to us. [contact-form id="3" /] Thanks [gallery ids="1,2"]');
    expect(removed.changed).toBe(true);
    expect(removed.html).toBe("Write to us.  Thanks ");
  });

  it("leaves bracketed words that are not shortcodes alone", () => expect(wordpressShortcodes("See [1] and [ note ]").html).toBe("See [1] and [ note ]"));
});
