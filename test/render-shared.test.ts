// The pieces every theme builds on: captions and photo shapes, standalone links, the marked menu
// item, the pager, short dates and section names inside a sentence.

import { describe, expect, it } from "vitest";
import { markCurrent, menuList, paginationNav } from "../src/render/document";
import { renderMarkdown } from "../src/render/markdown";
import type { MediaRef, SiteData } from "../src/render/types";
import { monthDay, shortDate } from "../themes/shared/dates";
import { nameInSentence } from "../themes/shared/labels";

const media = (url: string): MediaRef | null => {
  const tall = url.includes("tall");
  return url.startsWith("/media/") ? { url, alt: "Library text", width: tall ? 800 : 1200, height: tall ? 1200 : 800, srcset: "", mime: "image/png" } : null;
};
const bodyOf = (markdown: string): string => String(renderMarkdown(markdown, media).html);

describe("photos in the text", () => {
  it("shows an image's Markdown title as an escaped caption, not a tooltip", () => {
    const body = bodyOf('![A desk](/media/desk.png "Morning <b>light</b> & quiet")');
    expect(body).toMatch(/^<figure class="photo-block"><img [^>]*alt="A desk"[^>]*><figcaption>Morning &lt;b&gt;light&lt;\/b&gt; &amp; quiet<\/figcaption><\/figure>\s*$/);
    expect(body).not.toContain("title=");
  });

  it("marks a lone photo by its shape and leaves other images as they are", () => {
    expect(bodyOf("![](/media/tall.png)")).toContain('<p class="photo-block photo-tall"><img');
    expect(bodyOf("![](/media/desk.png)")).toContain('<p class="photo-block"><img');
    const inText = bodyOf('Some text ![](/media/desk.png "A tooltip") goes on.');
    expect(inText).toContain('title="A tooltip"');
    expect(inText).not.toContain("figure");
    expect(bodyOf("![](/media/desk.png) ![](/media/desk.png)")).not.toContain("photo-block");
  });

  it("keeps the paragraph around a photo inside a tight list", () => {
    expect(bodyOf('- ![](/media/desk.png "Note")')).not.toContain("figure");
  });
});

describe("standalone links", () => {
  it("marks a paragraph that is only a link ending in an arrow", () => {
    expect(bodyOf("[Get in touch →](/contact)")).toBe('<p class="standalone-link"><a href="/contact">Get in touch →</a></p>\n');
    expect(bodyOf("[say hello ->](/contact)")).toContain('class="standalone-link"');
  });

  it.each(["[Get in touch](/contact)", "Then [get in touch →](/contact)", "[One →](/a) [Two →](/b)", "Read on →"])("leaves %s as text", (markdown) => {
    expect(bodyOf(markdown)).not.toContain("standalone-link");
  });
});

describe("current menu item", () => {
  const menu = [
    { label: "Home", url: "/", children: [] },
    { label: "Writing", url: "/writing", children: [{ label: "Walks", url: "/walks", children: [] }] },
  ];
  const listFor = (path: string, sectionPath?: string | null) => String(menuList(markCurrent(menu, path, sectionPath), { nested: true }));

  it("calls only the page itself the current page", () => {
    expect(listFor("/writing")).toContain('<a href="/writing" aria-current="page">');
    expect(listFor("/")).toContain('<a href="/" aria-current="page">');
  });

  it("marks the section of a post and of a later list page as true", () => {
    for (const marked of [listFor("/a-post", "/writing"), listFor("/writing/page/2")]) {
      expect(marked).toContain('<a href="/writing" aria-current="true">');
      expect(marked.match(/aria-current/g)?.length).toBe(1);
    }
    expect(listFor("/a-post", "/walks")).toContain('<a href="/walks" aria-current="true">');
  });

  it("marks nothing for a page outside every section", () => {
    expect(listFor("/about")).not.toContain("aria-current");
    expect(listFor("/writings", null)).not.toContain("aria-current");
  });
});

describe("pager", () => {
  const middle = { page: 2, pages: 3, previous: "/log", next: "/log/page/3" };

  it("puts the count between the links, with a placeholder for a missing one", () => {
    expect(String(paginationNav(middle))).toMatch(/rel="prev"[^>]*>Newer<[\s\S]*Page 2 of 3[\s\S]*rel="next"[^>]*>Older</);
    expect(String(paginationNav({ ...middle, page: 1, previous: null }))).toMatch(/Pages">\s*<span><\/span>\s*<span class="pagination-count">/);
  });

  it("puts the count first and takes the theme's words", () => {
    const pager = String(paginationNav(middle, { previous: "<- newer", next: "older ->", count: (page, pages) => `page ${page} / ${pages}`, countPlace: "first" }));
    expect(pager).toBe('<nav class="pagination pagination-count-first" aria-label="Pages"><span class="pagination-count">page 2 / 3</span><span class="pagination-links"><a rel="prev" href="/log">&lt;- newer</a><a rel="next" href="/log/page/3">older -&gt;</a></span></nav>');
  });

  it("draws nothing for a single page", () => {
    expect(String(paginationNav({ page: 1, pages: 1, previous: null, next: null }))).toBe("");
  });
});

describe("list wording", () => {
  it("writes a short date in the site's format", () => {
    const dateIn = (dateFormat: SiteData["dateFormat"]) => shortDate({ dateFormat, timeZone: "UTC" } as SiteData, "2026-12-18T09:00:00.000Z");
    expect(dateIn("d MMMM yyyy")).toBe("18 Dec 2026");
    expect(dateIn("MMMM d, yyyy")).toBe("Dec 18, 2026");
    expect(dateIn("yyyy-MM-dd")).toBe("2026-12-18");
  });

  it("gives September three letters", () => {
    const site = { dateFormat: "d MMMM yyyy", timeZone: "UTC" } as SiteData;
    expect(shortDate(site, "2026-09-14T09:00:00.000Z")).toBe("14 Sep 2026");
    expect(monthDay(site, "2026-09-14T09:00:00.000Z")).toBe("14 Sep");
  });

  it("lower-cases a section name inside a sentence but keeps abbreviations", () => {
    expect(nameInSentence("Writing")).toBe("writing");
    expect(nameInSentence("Field Notes")).toBe("field notes");
    expect(nameInSentence("AI Notes")).toBe("AI notes");
    expect(nameInSentence("Écrits")).toBe("écrits");
  });
});
