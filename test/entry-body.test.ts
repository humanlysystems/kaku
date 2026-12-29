// The stored body: what the server accepts, how plain text becomes one, and the HTML the site draws.

import { describe, expect, it } from "vitest";
import { bodyFromText, bodyText, checkedBody, readBody } from "../src/content/body";
import { codeLanguage, languageFromClasses, MAX_COLOURED_BLOCK_CHARS, MAX_COLOURED_BODY_CHARS } from "../src/content/code-languages";
import { renderBody, renderStoredBody } from "../src/render/body";
import { codeTokens } from "../src/render/code";
import { type BodyNode, embed, heading, link, paragraph, photo, plain, quote, stored, support, words } from "./body";
import { call, publishEntry, signedInAs } from "./helpers";

const drawn = (...blocks: BodyNode[]): string => String(renderStoredBody(stored(...blocks), () => null).html);
/** The same without the places where a long word may break, which have a test of their own. */
const unbroken = (markup: string): string => markup.replaceAll("<wbr>", "");
const marked = (text: string, ...marks: string[]): BodyNode => ({ ...words(text), marks: marks.map((type) => ({ type })) });
const list = (type: "bullet_list" | "ordered_list", ...items: BodyNode[][]): BodyNode => ({ type, content: items.map((content) => ({ type: "list_item", content })) });
const row = (type: "table_header" | "table_cell", ...cells: string[]): BodyNode => ({ type: "table_row", content: cells.map((cell) => ({ type, content: [paragraph(cell)] })) });

describe("plain text", () => {
  it("shows characters that other systems read as formatting exactly as typed", () => {
    const text = "# Not a heading\n\n> Not a quote, *not italic*, **not bold**, `not code`\n\n- Not a list\n\n---\n\n[not a link](/about) ![not a photo](/media/a.jpg)\n\n[[support]]";
    const html = unbroken(String(renderBody(bodyFromText(text), () => null).html));
    expect(html).toBe(text.split("\n\n").map((line) => `<p>${line.replace(">", "&gt;").replaceAll("`", "&#96;")}</p>\n`).join(""));
    expect(bodyText(bodyFromText(text))).toBe(text);
  });

  it("keeps line breaks and links web addresses without the punctuation after them", () => {
    expect(unbroken(String(renderBody(bodyFromText("One\r\ntwo (https://example.com/a_b)."), () => null).html))).toBe('<p>One<br>\ntwo (<a href="https://example.com/a_b" rel="noopener">https://example.com/a_b</a>).</p>\n');
  });

  it("reads a stored text that is not a document as plain text", () => expect(bodyText(readBody("Older words."))).toBe("Older words."));
});

describe("drawing a body", () => {
  it("draws headings with ids of their own, quotes, lists, code and dividers", () => {
    expect(drawn(heading("Tea"), heading("Tea", 3))).toBe('<h2 id="tea">Tea</h2>\n<h3 id="tea-2">Tea</h3>\n');
    expect(drawn(quote("Slow."))).toBe("<blockquote>\n<p>Slow.</p>\n</blockquote>\n");
    expect(drawn(list("bullet_list", [paragraph("a"), list("ordered_list", [paragraph("b")])]))).toBe("<ul>\n<li>a\n<ol>\n<li>b</li>\n</ol>\n</li>\n</ul>\n");
    expect(drawn(list("bullet_list", [paragraph("a"), paragraph("b")]))).toBe("<ul>\n<li>\n<p>a</p>\n<p>b</p>\n</li>\n</ul>\n");
    expect(drawn({ type: "code_block", content: [words("<b>")] }, { type: "horizontal_rule" })).toBe("<pre><code>&lt;b&gt;\n</code></pre>\n<hr>\n");
  });

  it("colours code that names a language, and leaves the rest plain", () => {
    const rust = String(renderStoredBody(stored({ type: "code_block", attrs: { language: "rust" }, content: [words('let s = "<b>";')] }), () => null).html);
    expect(rust).toContain('<pre><code class="language-rust hljs"><span class="hljs-keyword">let</span>');
    expect(rust).toContain('<span class="hljs-string">&quot;&lt;b&gt;&quot;</span>');
    expect(rust).not.toContain("<b>");
    const long = "x".repeat(MAX_COLOURED_BLOCK_CHARS + 1);
    expect(String(renderStoredBody(stored({ type: "code_block", attrs: { language: "rust" }, content: [words(long)] }), () => null).html)).toBe(`<pre><code class="language-rust">${long}\n</code></pre>\n`);
  });

  it("colours at most a body's allowance of code, so one post cannot take a build's time", () => {
    const block = (text: string): BodyNode => ({ type: "code_block", attrs: { language: "ini" }, content: [words(text)] });
    const full = "a".repeat(MAX_COLOURED_BLOCK_CHARS);
    const blocks = Array.from({ length: 25 }, () => block(full));
    const html = String(renderStoredBody(stored(...blocks, block("x = 1")), () => null).html);
    expect(html.split('class="language-ini hljs"').length - 1).toBe(MAX_COLOURED_BODY_CHARS / MAX_COLOURED_BLOCK_CHARS);
    expect(html.split('class="language-ini"').length - 1).toBe(25 + 1 - MAX_COLOURED_BODY_CHARS / MAX_COLOURED_BLOCK_CHARS);
  });

  it("reads a language from pasted classes and other names for it", () => {
    expect([languageFromClasses("hljs language-rs"), languageFromClasses("lang-TSX"), languageFromClasses("language-cobol"), languageFromClasses("language-constructor"), codeLanguage("c#")]).toEqual(["rust", "typescript", "", "", "csharp"]);
  });

  it("gives the editor coloured stretches that line up with the code's characters", () => {
    const code = 'let s = "<&>"; // done';
    const tokens = codeTokens(code, "rust");
    expect(tokens.map(({ from, to, className }) => [code.slice(from, to), className])).toEqual([["let", "hljs-keyword"], ["s", "hljs-variable"], ['"<&>"', "hljs-string"], ["// done", "hljs-comment"]]);
    expect(codeTokens(code, "")).toEqual([]);
  });

  it("refuses a stored code block with a language Kaku does not know", () => {
    expect(() => checkedBody(JSON.stringify(stored({ type: "code_block", attrs: { language: "brainfuck" }, content: [words("+")] })))).toThrow();
  });

  it("draws a table with its header row", () => {
    expect(drawn({ type: "table", content: [row("table_header", "Day"), row("table_cell", "Monday")] })).toBe("<div class=\"table-scroll\"><table>\n<thead>\n<tr><th>Day</th></tr>\n</thead>\n<tbody>\n<tr><td>Monday</td></tr>\n</tbody>\n</table></div>\n");
  });

  it("lets a long address in the text break, and keeps its link whole", () => {
    const href = "https://example.com/a-long-path-to-somewhere";
    const text = { type: "text", text: href, marks: [{ type: "link", attrs: { href } }] };
    const out = drawn({ type: "paragraph", content: [text] });
    expect(out).toContain(`href="${href}"`);
    expect(out).toContain("https://<wbr>");
    expect(out.replace(/<[^>]+>/g, "").trim()).toBe(href);
  });

  it("keeps one link around text that is partly bold", () => {
    const bold = { ...link("bold", "/a"), marks: [{ type: "link", attrs: { href: "/a" } }, { type: "strong" }] };
    expect(drawn(paragraph(link("a ", "/a"), bold, " b"))).toBe('<p><a href="/a">a <strong>bold</strong></a> b</p>\n');
    expect(drawn(paragraph(marked("a", "em"), marked("b", "em", "strong"), marked("c", "strong")))).toBe("<p><em>a<strong>b</strong></em><strong>c</strong></p>\n");
  });

  it("writes no address that is not safe, and escapes the rest", () => {
    const html = drawn(paragraph(link("press", "javascript:alert(1)"), link("me", 'https://example.com/"onclick="x')), photo("data:image/svg+xml,x"), photo('/media/"x', "<i>"));
    expect(html).not.toMatch(/javascript:|data:|"onclick|<i>/);
    expect(html).toContain("press<a href=");
  });

  it("draws the support block as the owner's link, or not at all", () => {
    const owner = { provider: "kofi" as const, url: "https://ko-fi.com/someone", buttonText: "Support my writing", placement: "block-only" as const };
    expect(String(renderStoredBody(stored(support), () => null, owner).html)).toContain('<a class="support-button" href="https://ko-fi.com/someone" rel="noopener">Support my writing</a>');
    expect(drawn(support)).toBe("");
  });

  it("draws nothing for a body without words, and knows a body of photos only", () => {
    const empty = renderStoredBody(stored({ type: "paragraph" }), () => null);
    expect([empty.html.value, empty.text, empty.onlyPhotos]).toEqual(["", "", false]);
    expect(renderStoredBody(stored(photo("/media/a.jpg"), { type: "paragraph" }), () => null).onlyPhotos).toBe(true);
    expect(renderStoredBody(stored(photo("/media/a.jpg"), paragraph("Words.")), () => null).onlyPhotos).toBe(false);
  });
});

describe("what the server accepts", () => {
  const nested = (depth: number): BodyNode => (depth === 0 ? paragraph("deep") : { type: "blockquote", content: [nested(depth - 1)] });

  it("drops what the schema does not know and keeps the rest", () => {
    expect(checkedBody(stored({ ...paragraph("Words."), attrs: { onclick: "x" } }))).toBe(stored(paragraph("Words.")));
    expect(checkedBody("")).toBe("");
  });

  it.each([
    ["text that is not JSON", "Words."],
    ["an unknown block", stored({ type: "script", content: [words("x")] })],
    ["a block that does not start at the document", JSON.stringify(paragraph("x"))],
    ["text outside a paragraph", stored(words("x"))],
    ["a heading of another size", stored({ ...heading("x"), attrs: { level: 1 } })],
    ["an embed that is not a video", stored(embed("https://example.com/"))],
    ["an address that is not text", stored({ type: "image", attrs: { src: 7 } })],
    ["nesting without end", stored(nested(60))],
  ])("refuses %s", (_name, body) => expect(() => checkedBody(body)).toThrow());

  it("answers a malformed body with a field error and keeps the saved text", async () => {
    const cookie = await signedInAs("body-check@site.example", "owner");
    const id = await publishEntry(cookie, "post", "body-check");
    const read = async () => ((await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number; body_json: string } }).entry;
    const before = await read();
    const refused = await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie, body: { version: before.version, body_json: "# Words" } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ field: "body_json" });
    expect((await read()).body_json).toBe(plain("Some words here."));
  });
});
