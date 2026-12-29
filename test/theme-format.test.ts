// The template reader on its own: the syntax, escaping by place, the checker's messages, the limits,
// and templates written to break out of them.

import { describe, expect, it } from "vitest";
import { raw } from "../src/lib/html";
import type { SiteData, ThemeManifest } from "../src/render/types";
import { checkTemplate } from "../src/theme-format/check";
import { compileTheme } from "../src/theme-format/compile";
import { readStylesheet } from "../src/theme-format/css";
import { TemplateError, TemplateRenderError } from "../src/theme-format/errors";
import { MAX_NESTING_DEPTH, MAX_OUTPUT_CHARS, MAX_STYLESHEET_ERRORS, MAX_TEMPLATE_CHARS } from "../src/theme-format/limits";
import { sectionData } from "../src/theme-format/data";
import { validLayoutOptions } from "../themes/manifests";
import { readManifest } from "../src/theme-format/manifest";
import { parseTemplate } from "../src/theme-format/parser";
import { renderTemplate, type RenderEnvironment } from "../src/theme-format/render";
import { templateSchema, type ObjectSchema } from "../src/theme-format/schema";
import minimalManifest from "../themes/minimal/theme.json";

const manifest = minimalManifest as unknown as ThemeManifest;

const site = { dateFormat: "d MMMM yyyy", timeZone: "UTC" } as SiteData;

const environment = (partials: Record<string, string> = {}): RenderEnvironment => ({
  partials: Object.fromEntries(Object.entries(partials).map(([name, source]) => [name, parseTemplate(source, `templates/partials/${name}.html`)])),
  kakuPart: (name) => `[${name}]`,
  helpers: { site, formatDate: (iso) => `full:${iso.slice(0, 10)}`, asset: (name) => `/_kaku/site/${name}` },
});

const render = (source: string, data: unknown, partials: Record<string, string> = {}): string => renderTemplate(parseTemplate(source, "templates/test.html"), data, environment(partials)).value;

const parseError = (source: string): TemplateError => {
  try {
    parseTemplate(source, "templates/post.html");
  } catch (error) {
    if (error instanceof TemplateError) return error;
    throw error;
  }
  throw new Error("The template parsed");
};

const SCHEMA: ObjectSchema = {
  type: "object",
  about: "",
  fields: {
    entry: { type: "object", about: "", fields: { title: { type: "text", about: "", example: "" }, html: { type: "html", about: "", example: "" }, publishedAt: { type: "date", about: "", example: "" }, pinned: { type: "boolean", about: "", example: "" } } },
    list: { type: "object", about: "", fields: { total: { type: "number", about: "", example: "" }, entries: { type: "list", about: "", item: { type: "object", about: "", fields: { title: { type: "text", about: "", example: "" } } } } } },
  },
};

const check = (source: string, partials: Record<string, string> = {}, assets: string[] = []): string[] =>
  checkTemplate(parseTemplate(source, "templates/post.html"), SCHEMA, { partials: Object.fromEntries(Object.entries(partials).map(([name, text]) => [name, parseTemplate(text, `templates/partials/${name}.html`)])), assets: new Set(assets) }).map((error) => error.message);

describe("Template syntax", () => {
  it("places values escaped, and only SafeHtml as it is", () => {
    expect(render("<p>{{entry.title}}</p>", { entry: { title: "<b>Hi</b> & \"you\"" } })).toBe("<p>&lt;b&gt;Hi&lt;/b&gt; &amp; &quot;you&quot;</p>");
    expect(render("<div>{{entry.html}}</div>", { entry: { html: raw("<p>Body</p>") } })).toBe("<div><p>Body</p></div>");
    expect(render('<a title="{{entry.html}}">x</a>', { entry: { html: raw('<p class="a">') } })).toBe('<a title="&lt;p class=&quot;a&quot;&gt;">x</a>');
    expect(render("<p>{{missing.value}}</p>", {})).toBe("<p></p>");
    expect(render("<p>{{n}}</p>", { n: 0 })).toBe("<p>0</p>");
    expect(render("<p>{{flag}}{{group}}{{items}}</p>", { flag: true, group: { a: 1 }, items: [1] })).toBe("<p></p>");
  });

  it("chooses with #if, #unless and else, and repeats with #each and its loop values", () => {
    expect(render("{{#if a}}yes{{else}}no{{/if}}", { a: "x" })).toBe("yes");
    expect(render("{{#if a}}yes{{else}}no{{/if}}", { a: [] })).toBe("no");
    expect(render("{{#unless a}}none{{/unless}}", { a: "" })).toBe("none");
    expect(render("{{#each items}}{{@index}}:{{this}}{{#if @first}}F{{/if}}{{#if @last}}L{{/if}} {{/each}}", { items: ["a", "b", "c"] })).toBe("0:aF 1:b 2:cL ");
    expect(render("{{#each items}}x{{else}}empty{{/each}}", { items: [] })).toBe("empty");
    expect(render("{{items.1.name}}", { items: [{ name: "a" }, { name: "b" }] })).toBe("b");
  });

  it("looks names up from the innermost item outwards", () => {
    const data = { title: "Site", groups: [{ name: "G", entries: [{ title: "E" }] }] };
    expect(render("{{#each groups}}{{#each entries}}{{title}}/{{name}}/{{this.title}}{{/each}}{{/each}}|{{title}}", data)).toBe("E/G/E|Site");
  });

  it("never reads a prototype", () => {
    expect(render("{{constructor}}{{__proto__}}{{title.length}}{{toString}}{{items.length}}", { title: "abc", items: [1, 2] })).toBe("");
    expect(render("{{#if constructor}}bad{{/if}}{{#each __proto__}}bad{{/each}}", {})).toBe("");
  });

  it("drops the line of a standalone block tag", () => {
    expect(render("<ul>\n  {{#each items}}\n  <li>{{this}}</li>\n  {{/each}}\n</ul>\n", { items: ["a", "b"] })).toBe("<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>\n");
    expect(render("<p>{{#if a}}\nkept{{/if}}</p>", { a: true })).toBe("<p>\nkept</p>");
  });

  it("places partials with the same data, and Kaku's parts", () => {
    expect(render("<div>{{> card}}{{> kaku/share}}</div>", { title: "T" }, { card: "<b>{{title}}</b>" })).toBe("<div><b>T</b>[share]</div>");
  });

  it("runs only the four helpers", () => {
    expect(render('{{date d}}|{{date d "short"}}|{{date d "year"}}|{{date d "month-day"}}|{{date d "iso"}}', { d: "2026-12-18T09:00:00.000Z" }).replaceAll("<wbr>", "")).toBe("full:2026-12-18|18 Dec 2026|2026|18 Dec|2026-12-18T09:00:00.000Z");
    expect(render('{{plural n "post" "posts"}}/{{plural m "post" "posts"}}', { n: 1, m: 14 })).toBe("1 post/14 posts");
    expect(render("{{first-letter t}}", { t: "  Éclair" })).toBe("É");
    expect(render('<img src="{{asset "images/logo.png"}}" alt="">', {})).toBe('<img src="/_kaku/site/images/logo.png" alt="">');
    expect(parseError("{{uppercase entry.title}}").message).toContain('Unknown helper "uppercase"');
  });
});

describe("Escaping by place", () => {
  it("lets only safe addresses into link attributes", () => {
    expect(render('<a href="{{u}}">x</a>', { u: "javascript:alert(1)" })).toBe('<a href="">x</a>');
    expect(render('<a href="{{u}}">x</a>', { u: " JaVaScRiPt:alert(1)" })).toBe('<a href="">x</a>');
    expect(render('<a href="{{u}}">x</a>', { u: "//evil.example" })).toBe('<a href="">x</a>');
    expect(render('<a href="{{u}}">x</a>', { u: "/blog?a=1&b=2" })).toBe('<a href="/blog?a=1&amp;b=2">x</a>');
    expect(render('<a href="/tag/{{u}}">x</a>', { u: "javascript:alert(1)" })).toBe('<a href="/tag/">x</a>');
    expect(render('<a href="mailto:{{u}}">x</a>', { u: "a@example.com" })).toBe('<a href="mailto:a@example.com">x</a>');
    expect(render('<img src="{{#if a}}{{u}}{{/if}}" alt="">', { a: true, u: "data:text/html,x" })).toBe('<img src="" alt="">');
    expect(render('<a href="{{#if a}}/x{{/if}}{{u}}">x</a>', { a: false, u: "javascript:alert(1)" })).toBe('<a href="">x</a>');
  });

  it("refuses placeholders where escaping cannot protect them", () => {
    expect(parseError("<{{tag}}>").message).toContain("tag name");
    expect(parseError("</{{tag}}>").message).toContain("tag name");
    expect(parseError("<{{#if a}}script{{/if}}>").message).toContain("tag name");
    expect(parseError('<a {{attr}}="x">').message).toContain("attribute name");
    expect(parseError("<a href={{u}}>").message).toContain("must be quoted");
    expect(parseError('<p style="color: {{c}}">').message).toContain("style attribute");
    expect(parseError("<!-- {{x}} -->").message).toContain("comment");
    expect(parseError('<a href="{{> card}}">x</a>').message).toContain("between tags");
  });

  it("refuses markup that runs script, so an uploaded theme's scripts stay off", () => {
    expect(parseError("<script>alert(1)</script>").message).toContain("<script>");
    expect(parseError("<SCRIPT src=x></SCRIPT>").message).toContain("<script>");
    expect(parseError('<img src="x" onerror="alert(1)">').message).toContain("onerror");
    expect(parseError('<a href="javascript:alert(1)">x</a>').message).toContain("javascript:");
    expect(parseError('<a href=" java\tscript:alert(1)">x</a>').message).toContain("javascript:");
    expect(parseError('<a href="java{{x}}script:alert(1)">x</a>').message).toContain("Write the start of a link before any value");
    expect(parseError('<iframe srcdoc="x"></iframe>').message).toContain("<iframe>");
    expect(parseError('<svg><animate attributeName="href" values="javascript:alert(1)"/></svg>').message).toContain("<animate>");
    expect(parseError('<style>body{}</style>').message).toContain("<style>");
    expect(parseError('<base href="https://evil.example/">').message).toContain("<base>");
  });

  it("reads comments, character references and text-only elements as a browser does", () => {
    // A link scheme spelled with character references decodes to javascript: in the browser.
    expect(parseError('<a href="&#106;avascript:alert(1)">x</a>').message).toContain("character references");
    expect(parseError('<a href="javascript&colon;alert(1)">x</a>').message).toContain("character references");
    expect(render('<a href="/search?a=1&amp;b=2">x</a>', {})).toBe('<a href="/search?a=1&amp;b=2">x</a>');
    // Browsers end a comment at "--!>" and at "<!-->", so markup after either is live.
    expect(parseError('<!-- x --!><a href="{{u}}" {{v}}>').message).toContain("attribute name");
    expect(parseError('<!--><a {{v}}>').message).toContain("attribute name");
    expect(parseError('<!---><a {{v}}>').message).toContain("attribute name");
    expect(render("<!-- a -- b --><p>{{t}}</p>", { t: "x" })).toBe("<!-- a -- b --><p>x</p>");
    for (const element of ["textarea", "title", "xmp", "noembed", "noframes", "plaintext"]) expect(parseError(`<${element}><img src=x></${element}>`).message).toContain(`<${element}>`);
  });

  it("refuses markup that the browser and this reader would split differently", () => {
    // A block inside a name: browsers join the text on both sides, so these spell <meta> and http-equiv.
    expect(parseError('<me{{#if site.title}}{{/if}}ta charset="x">').message).toContain("followed by a space");
    expect(parseError('<a ht{{#if site.title}}{{/if}}tp-equiv="refresh">x</a>').message).toContain("followed by a space");
    expect(parseError('<a{{#if site.title}}{{/if}}x="1">x</a>').message).toContain("followed by a space");
    expect(render('<a{{#if a}} class="y"{{/if}}>x</a>', { a: true })).toBe('<a class="y">x</a>');
    expect(render('<a class="z"{{#if a}} id="y"{{else}} id="w"{{/if}}>x</a>', { a: false })).toBe('<a class="z" id="w">x</a>');
    // A closing tag with a quoted value: browsers read past the ">" inside the quotes.
    expect(parseError('</p title="><i x="><meta http-equiv=refresh>">').message).toContain("closing tag");
    expect(render("<p>x</p >", {})).toBe("<p>x</p >");
    // A "/" after an attribute name ends it: browsers read ="... after it as a new attribute name, not a value.
    expect(parseError('<img alt /="><meta http-equiv=refresh content=0;url=//x>">').message).toContain("<meta>");
    expect(parseError('<a x /=" onclick=y">x</a>').message).toContain("onclick");
    expect(render('<img alt="" />', {})).toBe('<img alt="" />');
    // Declarations other than comments, such as CDATA inside svg, are read by other rules.
    // A comment ends at once only after "<!--" with ">" or "->", not after "<!--x>".
    expect(parseError('<!--x><a title="--><meta http-equiv="refresh" content="0;url=https://evil.example/">">').message).toContain("meta");
    expect(render("<!--->x", {})).toBe("<!--->x");
    expect(parseError('<!--!><a title=\'--><meta http-equiv="refresh" content="0;url=https://evil.example/">\'>x</a>').message).toContain("meta");
    expect(parseError('<!---!><a title=\'--><meta http-equiv="refresh">\'>x</a>').message).toContain("meta");
    expect(render("<!---->x<!-- a --!>y", {})).toBe("<!---->x<!-- a --!>y");
    // An attribute name waits for its "=" across spaces in browsers, so a block then "=" is refused.
    expect(parseError('<a href {{#if site.title}}{{/if}} =" title=\'"><meta http-equiv="refresh">\'>x</a>').message).toContain("cannot be followed by =");
    expect(render('<a {{#if a}} class="x"{{/if}} href="/">x</a>', { a: true })).toContain('class="x" href="/"');
    expect(parseError('<svg><![CDATA[><a {{v}}>]]></svg>').message).toContain("<! declarations");
    expect(parseError("<!DOCTYPE html><p>x</p>").message).toContain("<! declarations");
    expect(parseError("<?php x ?>").message).toContain("processing instructions");
  });

  it("checks a link's scheme in each branch of a block", () => {
    // A branch the value's end never sees still reaches the page.
    expect(parseError('<a href="{{#if site.title}}javascript:alert(1){{else}}{{/if}}">x</a>').message).toContain("javascript:");
    expect(parseError('<a href="{{#if a}}&#106;avascript:alert(1){{/if}}">x</a>').message).toContain("character references");
    // Branch text joined with the text around the block into a scheme.
    expect(parseError('<a href="{{#if a}}java{{else}}https{{/if}}script:alert(1)">x</a>').message).toContain("Write the start of a link outside {{#if}} blocks");
    expect(parseError('<a href="{{#if a}}{{else}}x{{/if}}javascript:alert(1)">x</a>').message).toContain("Write the start of a link outside {{#if}} blocks");
    // A branch that closes a settled link and opens another is checked, though {{else}} drops it.
    expect(parseError('<a href="/x{{#if a}}"><a href="javascript:alert(1){{else}}y{{/if}}">x</a>').message).toContain("javascript:");
    expect(parseError('<a src="/x{{#if a}}" href="javascript:alert(1){{else}}/y{{/if}}">x</a>').message).toContain("javascript:");
    expect(parseError('<a href="/x{{#if a}}"><a href="java{{else}}y{{/if}}script:alert(1)">x</a>').message).toContain("Write the start of a link outside {{#if}} blocks");
    // Text before a placeholder cannot join the value into a scheme.
    expect(render('<a href="{{u}}/x{{v}}">x</a>', { u: "/a", v: "b" })).toBe('<a href="/a/xb">x</a>');
    // A value at the start may come out empty, so it settles nothing: text after it is checked on its own.
    expect(parseError('<a href="{{x}}javascript:alert(1)">x</a>').message).toContain("javascript:");
    expect(parseError('<a href="{{x}}{{y}}:alert(1)">x</a>').message).toContain("Write the start of a link before any value");
    expect(render('<a href="{{x}}">x</a>', { x: raw("javascript:alert(1)") })).toBe('<a href="">x</a>');
    expect(parseError('<a href="{{x}}java{{y}}script:alert(1)">x</a>').message).toContain("Write the start of a link before any value");
    expect(parseError('<a href="j{{entry.title}}script:alert(1)">x</a>').message).toContain("Write the start of a link before any value");
    expect(parseError('<a href="{{#each list}}java{{/each}}script:alert(1)">x</a>').message).toContain("Write the start of a link outside {{#if}} blocks");
    // The empty branch leaves the scheme open, so the text after the block is read from the block's start.
    expect(parseError('<a href="{{#if a}}/x{{/if}}javascript:alert(1)">x</a>').message).toContain("javascript:");
    expect(parseError('<a href="ja{{#if a}}/x{{/if}}vascript:alert(1)">x</a>').message).toContain("javascript:");
    // Branches that settle the scheme themselves, and placeholders, are fine.
    expect(render('<a href="{{#if a}}/notes{{else}}/{{/if}}">x</a>', { a: true })).toBe('<a href="/notes">x</a>');
    expect(render('<a href="/tag/{{#if a}}x{{else}}y{{/if}}">x</a>', { a: false })).toBe('<a href="/tag/y">x</a>');
    expect(render('<a href="{{#if a}}{{u}}{{else}}/{{/if}}">x</a>', { a: true, u: "/p" })).toBe('<a href="/p">x</a>');
  });

  it("drops a script scheme split by a tab or newline later in a link", () => {
    expect(render('<a href="/x{{u}}">x</a>', { u: "" })).toBe('<a href="/x">x</a>');
    expect(render('<a href="{{#if a}}/x{{/if}}{{u}}">x</a>', { a: false, u: "java\tscript:alert(1)" })).toBe('<a href="">x</a>');
    expect(render('<a href="{{#if a}}/x{{/if}}{{u}}">x</a>', { a: false, u: "java\nscript:alert(1)" })).toBe('<a href="">x</a>');
  });

  it("needs each block to end in the same place in the HTML as it starts", () => {
    expect(render('<a{{#if c}} class="x"{{/if}} href="/">y</a>', { c: true })).toBe('<a class="x" href="/">y</a>');
    expect(parseError("{{#if a}}<a {{/if}}>").message).toContain("ends in a different place");
    expect(parseError('<a class="{{#if a}}x" {{/if}}>').message).toContain("ends in a different place");
    expect(parseError("{{#if a}}<p>{{else}}<a {{/if}}").message).toContain("ends in a different place");
  });
});

describe("Reading mistakes", () => {
  it("reports the file, line and column", () => {
    const error = parseError("<p>\n  {{#if a}}\n</p>");
    expect(error.message).toBe("templates/post.html:2:3: {{#if}} is never closed with {{/if}}.");
    expect(parseError("{{#each a}}{{/if}}").message).toContain("{{/if}} closes {{#each}}, opened at line 1");
    expect(parseError("{{/each}}").message).toContain("never opened");
    expect(parseError("{{else}}").message).toContain("outside any");
    expect(parseError("{{{entry.html}}}").message).toContain("Triple braces");
    expect(parseError("{{entry.title").message).toContain("no closing }}");
    expect(parseError("{{#with entry}}{{/with}}").message).toContain("The blocks are");
    expect(parseError("{{#if a == b}}{{/if}}").message).toContain("no expressions");
    expect(parseError("{{entry.title()}}").message).toContain("not a placeholder name");
    expect(parseError('{{date "x}}').message).toContain("unclosed quote");
    expect(parseError("<a").message).toContain("ends inside a tag");
  });

  it("checks names against the page's fields and suggests the nearest", () => {
    expect(check("{{entry.titel}}")).toEqual(['templates/post.html:1:1: Unknown placeholder "entry.titel". Did you mean "entry.title"?']);
    expect(check("{{entri.title}}")).toEqual(['templates/post.html:1:1: Unknown placeholder "entri.title". Did you mean "entry.title"?']);
    expect(check("{{#each list.entries}}{{titl}}{{/each}}")[0]).toContain('Did you mean "title"?');
    expect(check("{{#each list.entries}}{{entry.title}}{{list.total}}{{/each}}")).toEqual([]);
    expect(check("{{entry}}")[0]).toContain("is a group of fields, not something to print. Place one of its fields, such as entry.title.");
    expect(check("{{list.entries}}")[0]).toContain("Repeat it with {{#each}}");
    expect(check("{{entry.pinned}}")[0]).toContain("Use it with {{#if}}");
    expect(check("{{#each entry}}{{/each}}")[0]).toContain("needs a list");
    expect(check("{{@index}}")[0]).toContain("only inside {{#each}}");
    expect(check("{{entry.title.length}}")[0]).toContain("which has no fields");
  });

  it("checks partials, parts, helpers and assets", () => {
    expect(check("{{> crad}}", { card: "" })[0]).toContain('There is no partial "crad" in templates/partials. Did you mean "card"?');
    expect(check("{{> card}}", { card: "{{entry.nope}}" })[0]).toMatch(/^templates\/partials\/card\.html:1:1: Unknown placeholder "entry.nope"/);
    expect(check("{{> kaku/coments}}")[0]).toContain('Did you mean "kaku/comments"?');
    expect(check("{{> loop}}", { loop: "{{> loop}}" })[0]).toContain("more than 8 deep");
    expect(check('{{date entry.publishedAt "long"}}')[0]).toContain("form is one of");
    expect(check('{{plural list.total "post"}}')[0]).toContain("takes 3 values");
    expect(check('{{plural entry.title "a" "b"}}')[0]).toContain("must be a number");
    expect(check('{{asset "images/logo.pmg"}}', {}, ["images/logo.png"])[0]).toContain('Did you mean "images/logo.png"?');
    expect(check('{{asset entry.title}}')[0]).toContain("file name in quotes");
    expect(check('{{date entry.publishedAt}}{{asset "images/logo.png"}}{{first-letter entry.title}}{{plural list.total "a" "b"}}', {}, ["images/logo.png"])).toEqual([]);
  });

  it("knows every field Minimal's post template may use", () => {
    const schema = templateSchema("post", manifest);
    expect(Object.keys(schema.fields)).toEqual(["site", "menus", "options", "page", "entry", "related", "comments", "share", "support", "contactForm", "policyPage"]);
  });
});

describe("Limits", () => {
  it("refuses a template over the size limit", () => {
    expect(parseError("x".repeat(MAX_TEMPLATE_CHARS + 1)).message).toContain(`the limit is ${MAX_TEMPLATE_CHARS}`);
  });

  it("refuses blocks nested too deep", () => {
    const deep = "{{#if a}}".repeat(MAX_NESTING_DEPTH + 1) + "{{/if}}".repeat(MAX_NESTING_DEPTH + 1);
    expect(parseError(deep).message).toContain(`nested more than ${MAX_NESTING_DEPTH} deep`);
  });

  it("reads a template at its size limit quickly", () => {
    const blocks = "{{#if a}}b{{/if}}";
    const sources = [
      `${" ".repeat(MAX_TEMPLATE_CHARS - 40)}x\n{{#if a}}\n{{/if}}\n`,
      `<a href="${" ".repeat(60_000)}/${blocks.repeat(Math.floor((MAX_TEMPLATE_CHARS - 60_100) / blocks.length))}">x</a>`,
      `<a href="${" ".repeat(60_000)}/${"{{site.title}}".repeat(4000)}">x</a>`,
      `<a href="${"a".repeat(60_000)}${"{{#if a}}/x{{/if}}".repeat(3500)}">x</a>`,
      `<a href="/${" ".repeat(60_000)}${blocks.repeat(Math.floor((MAX_TEMPLATE_CHARS - 60_100) / blocks.length))}">x</a>`,
    ];
    for (const source of sources) {
      const started = Date.now();
      parseTemplate(source, "templates/home.html");
      // Each takes about 40 ms; the slow forms took over a second here and twenty in Node.
      expect(Date.now() - started).toBeLessThan(500);
    }
  });

  it("stops a page that renders too much", () => {
    const data = { items: Array.from({ length: 300 }, (_, index) => index), big: "x".repeat(200_000) };
    expect(() => render("{{#each items}}{{big}}{{/each}}", data)).toThrow(TemplateRenderError);
    expect(() => render("{{#each items}}{{big}}{{/each}}", data)).toThrow(`more than ${MAX_OUTPUT_CHARS} characters`);
  });

  it("stops loops inside loops that write nothing", () => {
    const items = Array.from({ length: 200 }, (_, index) => index);
    expect(() => render("{{#each items}}{{#each items}}{{#each items}}{{/each}}{{/each}}{{/each}}", { items })).toThrow("steps to render");
  });

  it("stops partials that place each other at render time too", () => {
    expect(() => render("{{> a}}", {}, { a: "{{> b}}", b: "{{> a}}" })).toThrow("more than 8 deep");
  });
});

describe("theme.json", () => {
  const valid = { ...minimalManifest };

  it("accepts the bundled manifests", async () => {
    for (const name of ["minimal", "night", "iki", "ma", "satori", "wall", "stage", "front-page", "gazette", "interview", "journal", "panel", "reference", "initial", "rail", "folio"]) {
      const json = (await import(`../themes/${name}/theme.json`)).default;
      expect(readManifest(JSON.stringify(json)).errors.map((error) => error.message), name).toEqual([]);
    }
  });

  it("names each field that is wrong", () => {
    const messages = (value: unknown) => readManifest(JSON.stringify(value)).errors.map((error) => error.message);
    expect(messages({ ...valid, version: "one" })).toEqual(['theme.json: version must look like "1.0.0".']);
    expect(messages({ ...valid, categories: ["sports"] })[0]).toContain("categories must list one or more of minimal, editorial");
    expect(messages({ ...valid, defaultMode: "sepia" })[0]).toContain("defaultMode must be one of the theme's modes");
    expect(messages({ ...valid, accents: ["red"] })[0]).toContain("accents must list colours");
    expect(messages({ ...valid, layouts: [{ id: "a", label: "A", kind: "text" }, { id: "a", label: "B", kind: "photo" }] })[0]).toContain('"a" is used twice');
    const hiding = (hides: unknown) => messages({ ...valid, layouts: [{ id: "a", label: "A", kind: "text", hides }] });
    expect(hiding({ post: ["covers", "dates"], project: ["excerpts"] })).toEqual([]);
    for (const wrong of [["covers"], { note: ["covers"] }, { post: ["cover"] }, { post: [] }]) expect(hiding(wrong)[0]).toContain("layouts[0].hides must map post or project");
    expect(messages({ ...valid, menuPlaces: ["top"] })).toEqual([]);
    expect(messages({ ...valid, menuPlaces: ["left", "right"] })[0]).toContain("menuDefault must be one of the theme's menuPlaces, or off");
    expect(messages({ ...valid, menuPlaces: ["left", "right"], menuDefault: "off" })).toEqual([]);
    for (const wrong of [[], ["bottom"], "top"]) expect(messages({ ...valid, menuPlaces: wrong })[0]).toContain("menuPlaces must list one or more of top, left, right");
    expect(messages({ ...valid, optionz: [] })[0]).toContain('"optionz" is not a theme.json field');
    expect(messages({ ...valid, options: [{ name: "photoSide", label: "Photo side", values: ["left"] }] })[0]).toContain("values must be [false, true]");
    expect(messages({ ...valid, options: [{ name: "dropCaps", label: "Drop caps", values: [false, true] }] })).toEqual([]);
    expect(readManifest("{nope").errors[0]?.message).toContain("theme.json: is not valid JSON");
    expect(messages([])[0]).toContain("must be a JSON object");
  });
});

describe("Stylesheets", () => {
  const assets = new Set(["fonts/a.woff2", "images/b.png"]);

  it("rewrites url() to the theme's own files", () => {
    expect(readStylesheet("assets/style.css", 'src: url("fonts/a.woff2"); background: url(./images/b.png);', assets)).toEqual({ css: "src: asset(fonts/a.woff2); background: asset(images/b.png);", errors: [] });
  });

  it("refuses anything outside the theme, and @import", () => {
    const errors = (css: string) => readStylesheet("assets/style.css", css, assets).errors.map((error) => error.message);
    expect(errors("a{background:url(https://evil.example/x.png)}")[0]).toContain("points outside the theme");
    expect(errors("a{background:url(/media/x.png)}")[0]).toContain("points outside the theme");
    expect(errors("a{background:url(../../secrets.png)}")[0]).toContain("points outside the theme");
    expect(errors("a{background:url(//evil.example/x.png)}")[0]).toContain("points outside the theme");
    expect(errors("a{background:url(data:image/png;base64,AAAA)}")[0]).toContain("points outside the theme");
    expect(errors("a{background:url(images/missing.png)}")[0]).toContain("which is not in the theme");
    expect(errors('@import "other.css";')[0]).toContain("@import is not supported");
    expect(errors("a{background:u\\72l(https://evil.example/x.png)}")[0]).toContain("backslash escape");
    // image-set() and src() with a quoted address would load it without url().
    expect(errors('a{background:image-set("https://evil.example/x.png" 1x)}')[0]).toContain("image-set() with a quoted address");
    expect(errors('a{background:-webkit-image-set("https://evil.example/x.png" 1x)}')[0]).toContain("image-set() with a quoted address");
    expect(errors('@font-face{src:src("https://evil.example/a.woff2")}')[0]).toContain("src() with a quoted address");
    expect(errors("a{background:image-set(url(images/b.png) 1x)}")).toEqual([]);
    // A comment, a later candidate or a var() does not slip a quoted address past the check.
    expect(errors('a{background:image-set(/**/"https://evil.example/x.png" 1x)}')[0]).toContain("image-set() with a quoted address");
    expect(errors('a{background:image-set(url(images/b.png) 1x, "https://evil.example/x.png" 2x)}')[0]).toContain("image-set() with a quoted address");
    expect(errors("a{--a:'https://evil.example/x.png';background:image-set(var(--a))}")[0]).toContain("image-set() may list only url() files");
    expect(errors("a{background:image-set(url(images/b.png) 1x, var(--a) 2x)}")[0]).toContain("image-set() may list only url() files");
    expect(errors('@font-face{src:src(/* x */"https://evil.example/a.woff2")}')[0]).toContain("src() with a quoted address");
    expect(errors(".x{background:url(images/b.png#/*)} .y{background:image-set(\"https://evil.example/p.png\" 1x)} /* */")[0]).toContain("image-set() with a quoted address");
    expect(errors('a{background:url("/_kaku/anything"/**/)}').join(" ")).toMatch(/points outside the theme|one address/);
    expect(errors('a{background:url("https://evil.example/\\" x")} b{x:_url(style.css)}').join(" ")).toContain("one address");
    // A non-breaking space is not CSS whitespace: url(\u00a0"x"/*) is a bad url to browsers, so no comment opens there.
    expect(errors('.a{b:url(\u00a0"x"/*);} .y{background:url(https://evil.example/t.png)} */').join(" ")).toMatch(/one address|points outside/);
    // A quote inside an unquoted url() is refused, so the rewrite cannot change how quotes pair up.
    expect(errors('.a{content:"url(images/b.png?")} .b{content:"x"} /* " ; } .c{background:image-set("/admin/x" 1x)} */').length).toBeGreaterThan(0);
    // A comment left open would run on into the next stylesheet once they are joined.
    expect(errors(".a{color:red}/*")[0]).toContain("never closed");
    expect(errors('p{content:"abc\\')[0]).toContain("never closed");
    expect(errors("a{background:image-set(url(images/b.png) 1x")[0]).toContain("never closed");
    // A letter spelt as an escape outside a string can name a loader the scans miss, so it is refused.
    for (const sheet of ["a{b:\\41 src(url(images/b.png))} c{background:u\\72l(https://evil.example/x)}", '@\\69mport "https://evil.example/x.css";', "c{background:u\\rl(/*)} d{background:url(https://evil.example/x)} e{f:*/)}"]) expect(errors(sheet).join(" ")).toContain("backslash escape");
    // Escapes inside strings and of other characters stay allowed; an escape past Unicode is no crash.
    expect(errors('p::before{content:"\\201C"} .a\\:b{color:red}')).toEqual([]);
    expect(errors('p::before{content:"\\110000"}')).toEqual([]);
    // <!-- and --> are tokens of their own to a browser, so <!--url( is a url() the scans would miss.
    expect(errors('a{b:<!--url(/*)}\nbody{background:url(https://evil.example/x.png)}\nc{d:"*/"}').join(" ")).toContain("<!--");
    expect(errors("a{b:<!--url(images/b.png").join(" ")).toContain("<!--");
    expect(errors("a{color:red} --> b{color:blue}").join(" ")).toContain("-->");
    // image() and cross-fade() can take an address as a string, so like image-set() they list only url().
    expect(errors('a{background:image("https://evil.example/x.png")}').join(" ")).toContain("image()");
    expect(errors("a{background:cross-fade(url(https://evil.example/x.png) 50%, url(images/b.png))}").join(" ")).toContain("points outside");
    expect(errors("a{background:cross-fade(url(images/b.png) 50%, url(images/b.png))}")).toEqual([]);
    // After a candidate's url() only a size or percentage may follow: a custom function there can add an address.
    expect(errors('@function --f() { result: , "https://e.example/x" 1x; }\na{background-image:image-set(url(images/b.png) 0.1x --f())}').join(" ")).toContain("may list only url()");
    expect(errors("a{background:cross-fade(url(images/b.png) --f())}").join(" ")).toContain("may list only url()");
    expect(errors('a{background-image:image-set(url(images/b.png) 1x type("image/png"), url(images/b.png) 2.5dppx)}')).toEqual([]);
    expect(errors('div{--q:#url(images/b.png?/*) " */ ) "/*"; background-image: image-set("http://x" 1x); /* */}').length).toBeGreaterThan(0);
    for (const sheet of [`a{b:url(${" ".repeat(100_000)}x`, `a{b:${"image-set(".repeat(20_000)}`, `a{b:image-set(${"url(images/b.png) 1x, ".repeat(10_000)}x)}`]) {
      const begun = Date.now();
      expect(errors(sheet).length, sheet.slice(0, 30)).toBeGreaterThan(0);
      expect(Date.now() - begun, sheet.slice(0, 30)).toBeLessThan(2000);
    }
    expect(errors(`a{color:red}${" ".repeat(600 * 1024)}`)[0]).toContain("the limit is");
    // A list name inside a string is text, so it cannot cover a real list after it and hide that one.
    expect(errors('p{content:"image-set("} a{b:image-set(url(images/b.png) 1x type(") a{b:image-set(\'https://e.example/x\' 1x)} q{c:")}').length).toBeGreaterThan(0);
    expect(errors('p{content:"image-set(" } a{b:image-set("https://e.example/x" 1x)}').join(" ")).toContain("quoted address");
    expect(errors('p::before{content:"image-set(\'https://e.example/x\')"}')).toEqual([]);
    expect(errors(`a{content:"src(url(images/b.png) type('";}b{background-image:image-set("https://e.example/x.png" 1x)}c{content:"'))"}`).length).toBeGreaterThan(0);
    const many = errors("url(".repeat(100_000));
    expect(many.length).toBe(101);
    expect(many[100]).toContain("more problems like these");
    const started = Date.now();
    expect(errors(`a{background-image:image-set(url(images/b.png) ${"1".repeat(100_000)}!)}`).length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(2000);
    // A type() hint string runs no further than a browser's string does.
    expect(errors('a{background-image:image-set(url(images/b.png) type("\n) \'https://e.example/x\' ")\n)}').length).toBeGreaterThan(0);
    expect(errors('p::before{content:"<!-- -->"} /* <!-- */')).toEqual([]);
    // A hex escape's newline belongs to it, so the string goes on and the /* after it opens no comment.
    expect(errors('a{content:"\\31\n/*";} b{background:url(https://evil.example/x.png)} c{d:*/}').join(" ")).toContain("points outside");
    // An escaped ) or quote, or a newline, ends no url() for the browser, so such a url( is refused.
    expect(errors('@x url(images/b.png?\\)")/*";@import url(https://evil.example/x.css);*/').length).toBeGreaterThan(0);
    expect(errors('a{b:url("images/b.png?\\")";/*x*/}').length).toBeGreaterThan(0);
    // CR, CRLF and form feed end lines, and so strings, as they do for browsers.
    expect(errors('p{content:"a\r"/*"}a{background:url(https://evil.example/x)}*/').join(" ")).toContain("points outside");
    expect(errors('p{content:"a\f"/*"}a{background:url(https://evil.example/x)}*/').join(" ")).toContain("points outside");
    expect(errors('p{content:"a\\\r\n/*"}a{background:url(https://evil.example/x)}*/').join(" ")).toContain("points outside");
    // A /* inside an unquoted url() is part of the address, as browsers read it, not a comment.
    expect(errors('.x{background:image-set(url(images/b.png?/*) 1x,"https://evil.example/t.png" 2x)}/**/')[0]).toContain("image-set() with a quoted address");
    // Neither an escaped slash nor a string opens a comment that hides the next rule.
    expect(errors('a{content:"/*"}b{background:image-set("https://evil.example/x.png" 1x)}c{content:"*/"}')[0]).toContain("image-set() with a quoted address");
    expect(errors('a{x:\\/*;background:image-set("https://evil.example/x.png" 1x);y:*/}')[0]).toContain("image-set() with a quoted address");
    expect(errors('a{background:image-set(url(images/b.png) type("image/png") 1x, url(images/b.png) 2x)}')).toEqual([]);
    expect(errors("/* @import and image-set(\"https://x\") in a comment */ a{color:red}")).toEqual([]);
  });
});

describe("Theme folders", () => {
  const text = (value: object) => JSON.stringify(value);
  const folder = (templates: Record<string, string>, extra: Record<string, string> = {}) =>
    new Map<string, string>([["theme.json", text(minimalManifest)], ...Object.entries(templates).map(([name, source]): [string, string] => [`templates/${name}.html`, source]), ...Object.entries(extra)]);
  const required = { base: "{{content}}", home: "<p>{{site.title}}</p>", post: "<h1>{{entry.title}}</h1>", list: "<h1>{{section.name}}</h1>", "not-found": "<p>404</p>" };

  it("builds a folder with the five required templates", () => {
    const result = compileTheme("test", folder(required, { "assets/style.css": "body{}", "assets/fonts/a.woff2": "x", "assets/scripts/menu.js": "" }));
    expect(result.errors).toEqual([]);
    expect(result.bundle?.assets).toEqual({
      "fonts/a.woff2": { source: "/_kaku/themes/test/fonts/a.woff2", contentType: "font/woff2" },
      "scripts/menu.js": { source: "/_kaku/themes/test/scripts/menu.js", contentType: "text/javascript; charset=utf-8" },
    });
    expect(result.bundle?.scripts).toEqual(["scripts/menu.js"]);
  });

  it("refuses a script outside assets/scripts", () => {
    expect(compileTheme("test", folder(required, { "assets/menu.js": "" })).errors.map((error) => error.message)).toEqual([expect.stringContaining("assets/menu.js: is a script outside assets/scripts")]);
    // A partial placed many times over, a few levels deep, stops at the check's step limit.
    const fanOut = Object.fromEntries(Array.from({ length: 7 }, (_, level) => [`partials/f${level}`, level === 6 ? "<i>{{nope}}</i>" : `{{> f${level + 1}}}`.repeat(30)]));
    const begun = Date.now();
    const spread = compileTheme("test", folder({ ...required, ...fanOut, "not-found": "{{> f0}}" })).errors.map((error) => error.message);
    expect(Date.now() - begun).toBeLessThan(5000);
    expect(spread.some((message) => message.includes("place partials fewer times"))).toBe(true);
    expect(spread.length).toBeLessThanOrEqual(102);
    // Suggestions for long missing names stay cheap, and none are worked out past the error limit.
    const names = Array.from({ length: 400 }, (_, index) => `partials/${"n".repeat(60)}${index}`);
    const missing = `{{> ${"m".repeat(5000)}}}`.repeat(20);
    const quick = Date.now();
    compileTheme("test", folder({ ...required, ...Object.fromEntries(names.map((name) => [name, "<i></i>"])), "not-found": missing }));
    expect(Date.now() - quick).toBeLessThan(5000);
    // Broken stylesheets stop being read once they hold the error limit.
    const broken = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`assets/b${index}.css`, "url(".repeat(150)]));
    const sheetErrors = compileTheme("test", folder(required, broken)).errors.map((error) => error.message);
    expect(sheetErrors.length).toBeLessThanOrEqual(MAX_STYLESHEET_ERRORS + 2);
    expect(sheetErrors.at(-1)).toContain("299 more stylesheets were not checked");
    // Placeholder and partial names are capped, so a name cannot make each check step expensive.
    expect(() => parseTemplate(`{{entry.${"a".repeat(65)}}}`, "templates/home.html")).toThrow();
    expect(() => parseTemplate(`{{> ${"a".repeat(65)}}}`, "templates/home.html")).toThrow();
    expect(() => parseTemplate(`{{entry.${"a".repeat(64)}}}`, "templates/home.html")).not.toThrow();
    expect(compileTheme("test", folder(required, { [`assets/images/${"a".repeat(260)}.png`]: "x" })).errors.map((error) => error.message)).toEqual([expect.stringContaining("the limit is 255")]);
    // A partial name that matches a property every object has is still an unknown partial.
    expect(compileTheme("test", folder(required, { "templates/home.html": "{{> constructor}}" })).errors.map((error) => error.message)).toEqual([expect.stringContaining('no partial "constructor"')]);
    // Names every object has are not fields, partials, layout choices or file types.
    expect(check("{{entry.constructor}}{{#if constructor}}x{{/if}}")).toEqual([expect.stringContaining('Unknown placeholder "entry.constructor"'), expect.stringContaining('Unknown placeholder "constructor"')]);
    expect(compileTheme("test", folder(required, { "templates/partials/__proto__.html": "{{nothing}}" })).errors.map((error) => error.message)).toEqual([expect.stringContaining("is not a partial name")]);
    const oddAsset = compileTheme("test", folder(required, { "assets/x.constructor": "x" }));
    expect(oddAsset.errors.map((error) => error.message)).toEqual([expect.stringContaining("is not a file a theme's assets folder can hold")]);
    expect(validLayoutOptions(manifest, "cards", { constructor: "x", columns: 3 })).toEqual({ columns: 3 });
    const cards = { path: "/work", name: "Work", sectionDescription: "", type: "project", layout: "cards", layoutOptions: { constructor: "x", columns: 3 }, showCovers: true, showExcerpts: true, showDates: true, total: 0, feedPath: "" } as const;
    expect(() => sectionData(manifest, cards)).not.toThrow();
    const reservedLayout = { ...minimalManifest, layouts: [{ id: "constructor", label: "A", kind: "text" }, { id: "cards", label: "B", kind: "photo", options: { valueOf: ["a"] } }] };
    expect(readManifest(JSON.stringify(reservedLayout)).errors.map((error) => error.message)).toEqual([expect.stringContaining('"constructor" is a reserved name'), expect.stringContaining('"valueOf", which is a reserved name')]);
    // Each value a helper is given counts against the budget.
    const manyValues = `{{date ${"entry.title ".repeat(3000)}}}`;
    const valueFanOut = Object.fromEntries(Array.from({ length: 3 }, (_, level) => [`partials/v${level}`, level === 2 ? manyValues : `{{> v${level + 1}}}`.repeat(30)]));
    const valuesBegun = Date.now();
    const valueErrors = compileTheme("test", folder({ ...required, ...valueFanOut, "not-found": "{{> v0}}" })).errors.map((error) => error.message);
    expect(Date.now() - valuesBegun).toBeLessThan(5000);
    expect(valueErrors.some((message) => message.includes("place partials fewer times"))).toBe(true);
    const big = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`partials/p${index}`, " ".repeat(120 * 1024)]));
    expect(compileTheme("test", folder({ ...required, ...big })).errors.map((error) => error.message)).toEqual([expect.stringContaining("the limit is")]);
    const sheets = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`assets/s${index}.css`, `a{}${" ".repeat(400 * 1024)}`]));
    expect(compileTheme("test", folder(required, sheets)).errors.map((error) => error.message)).toEqual([expect.stringContaining("the limit is")]);
  });

  it("checks author.html and search.html against their own pages' fields", () => {
    expect(compileTheme("test", folder({ ...required, author: "{{author.name}}{{list.total}}", search: "{{search.results}}{{site.tags.0.count}}" })).errors).toEqual([]);
    expect(compileTheme("test", folder({ ...required, author: "{{section.name}}" })).errors.map((error) => error.message)).toEqual([expect.stringContaining('templates/author.html:1:1: Unknown placeholder "section.name"')]);
  });

  it("lists each missing template and each mistake", () => {
    const missing = compileTheme("test", folder({ base: "{{content}}" }));
    expect(missing.errors.map((error) => error.file)).toEqual(["templates/home.html", "templates/post.html", "templates/list.html", "templates/not-found.html"]);
    const broken = compileTheme("test", folder({ ...required, extra: "x" }, { "assets/x.svg": "<svg/>" }));
    expect(broken.errors.map((error) => error.message)).toEqual([expect.stringContaining("templates/extra.html: is not a template Kaku draws"), expect.stringContaining("assets/x.svg: is not a file")]);
  });

  it("checks a fallback template under every page it draws", () => {
    // tag.html is missing, so list.html also draws tag pages, where there is no section.
    expect(compileTheme("test", folder({ ...required, list: "{{section.name}}{{tag.name}}{{secton.name}}" })).errors.map((error) => error.message)).toEqual(['templates/list.html:1:29: Unknown placeholder "secton.name". Did you mean "section.name"?']);
  });
});
