// Writes the theme reference that ships with the starter theme (themes/minimal/REFERENCE.txt): the
// folder layout, the template syntax, the helpers, Kaku's parts, the limits, and every field each
// template receives with an example, all from the same constants and schema the checker uses. It is
// plain text, so it reads the same in any editor.

import { LAYOUT_DETAILS, type ThemeManifest } from "../render/types";
import { DATE_FORMS } from "./helpers";
import { MAX_NESTING_DEPTH, MAX_OUTPUT_CHARS, MAX_PARTIAL_DEPTH, MAX_RENDER_STEPS, MAX_TEMPLATE_CHARS, MAX_THEME_OPTIONS } from "./limits";
import { REQUIRED_TEMPLATES, TEMPLATE_FALLBACK, entrySchema, templateSchema, type FieldSchema, type ObjectSchema, type TemplateName } from "./schema";
import { STYLE_PART_GROUPS } from "../render/style-parts";
import { KAKU_PARTS } from "./types";

const WIDTH = 100;

/** Wraps a paragraph to WIDTH columns, each line after the first indented by `indent`. */
function wrap(text: string, indent: string): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && (indent.length + line.length + word.length + 1) > WIDTH) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((item, index) => (index === 0 ? item : `${indent}${item}`)).join("\n");
}

const PART_NOTES: Record<(typeof KAKU_PARTS)[number], string> = {
  comments: "A post's comments and the comment form. Classes: comments, comment-list, comment, comment-form, comment-pill, form-field, form-button, form-notice.",
  "contact-form": "The contact form on the page at /contact. Classes: contact-form, form-row, form-field, form-actions, form-button, form-note, form-notice.",
  newsletter: "The newsletter signup, when Integrations has it on. Classes: newsletter, newsletter-title, newsletter-row, form-field, form-button, form-note.",
  share: "The share buttons, as plain links. Copy link and Share… show only where Kaku's share script finds the browser can do them; the block then carries data-share-sheet when the phone has a share sheet. Classes: share, share-label, share-list, share-item, share-item-network, share-item-copy, share-item-native, share-button, share-<button>, share-status.",
  "search-box": "The site search button and box: a link to /search that Kaku's search script turns into a button opening the box in place, with results as the reader types. It places nothing while search is off in Settings › Reading. Classes: search-toggle (aria-expanded once the script runs), search-box, search-field, search-status, search-live, search-result-meta, search-result-excerpt, search-all.",
  "cookie-notice": "The cookie notice. Kaku already writes it first in the page body, where keyboard and screen reader users meet it first, so the part places nothing. Style it with the classes cookie-notice, cookie-actions and cookie-change.",
  pagination: "Newer, page numbers and Older on list and tag pages. Classes: pager, pager-newer, pager-older, pager-number, pager-gap, pager-off.",
  contents: "A post's contents list, when entry.contents has headings: a <details> that starts open, holding the heading Contents, the number of sections and the links. Kaku's contents script marks the link to the heading being read with aria-current=\"location\". It places nothing on a post without one. Classes: contents, contents-box, contents-summary, contents-title, contents-count, contents-chevron, contents-list.",
};

function fieldLines(path: string, field: FieldSchema, lines: string[]): void {
  const optional = field.optional ? " May be empty." : "";
  if (field.type === "object" && field.entry) {
    lines.push(`${path} (entry)`, `    ${wrap(`${field.about}${optional} Its fields are listed under "An entry".`, "    ")}`);
    return;
  }
  if (field.type === "object") {
    lines.push(`${path} (group)`, `    ${wrap(field.about + optional, "    ")}`);
    for (const [name, child] of Object.entries(field.fields)) fieldLines(`${path}.${name}`, child, lines);
    return;
  }
  if (field.type === "list") {
    lines.push(`${path} (list)`, `    ${wrap(`${field.about} Repeat it with {{#each}}; inside, each item's fields are named on their own.`, "    ")}`);
    const { item } = field;
    if (item.type === "object" && item.entry) lines.push(`    Each item is an entry; its fields are listed under "An entry".`);
    else if (item.type === "object") for (const [name, child] of Object.entries(item.fields)) fieldLines(`${path}[].${name}`, child, lines);
    else if (item.type !== "list") lines.push(`${path}[] (${item.type})`, `    ${wrap(`${item.about} Placed with {{this}}. Example: ${item.example}`, "    ")}`);
    return;
  }
  lines.push(`${path} (${field.type})`, `    ${wrap(`${field.about}${optional} Example: ${field.example}`, "    ")}`);
}

/** Every part of theme.json's style, by group, with the elements it paints. */
const stylePartLines = (): string =>
  Object.entries(STYLE_PART_GROUPS)
    .flatMap(([group, parts]) => [group, ...Object.entries(parts).map(([id, { name, selectors }]) => `  ${wrap(`${id}: ${name}. ${selectors.join(", ")}`, "      ")}`)])
    .join("\n");

const COMMON = ["site", "menus", "options", "page"];

function templateSection(title: string, schema: ObjectSchema, skip: readonly string[]): string {
  const lines = [title, "-".repeat(title.length), wrap(schema.about, ""), ""];
  for (const [name, field] of Object.entries(schema.fields)) if (!skip.includes(name)) fieldLines(name, field, lines);
  return lines.join("\n");
}

/** The whole reference for a theme with this manifest. */
export function referenceText(manifest: ThemeManifest): string {
  const base = templateSchema("base", manifest);
  const fallbacks = Object.entries(TEMPLATE_FALLBACK).map(([name, to]) => `${name}.html falls back to ${to}.html`).join("; ");
  const sections: [string, TemplateName][] = [["home.html", "home"], ["post.html, page.html, project.html and note.html", "post"], ["list.html", "list"], ["notes.html", "notes"], ["tag.html", "tag"], ["author.html", "author"], ["search.html", "search"], ["not-found.html", "not-found"]];
  return `KAKU THEME REFERENCE

This file describes the theme format: what a theme folder holds, how templates are written, and
every field each template receives. The starter theme next to this file is Minimal, written in
this format. Kaku writes this reference from the same rules it checks themes with.


THE FOLDER

theme.json          name, version, author, categories, modes, defaultMode, accents, accentsOnDark,
                    fonts, layouts, imageShape, noImage, menuDefault, menuPlaces, textCase, motion,
                    homeDefault, socialLinks, options and style
templates/          base.html, home.html, post.html, page.html, project.html, note.html,
                    list.html, notes.html, tag.html, author.html, search.html, not-found.html
templates/partials/ pieces the templates share, placed with {{> name}}; a partial in
                    templates/partials/cards/row.html is {{> cards/row}}
assets/             stylesheets (*.css, loaded in name order), fonts/ (WOFF2), images/ (PNG, JPEG,
                    WebP, AVIF) and scripts/ (small optional scripts)

${wrap(`Required: ${REQUIRED_TEMPLATES.map((name) => `${name}.html`).join(", ")}. A missing template falls back the way WordPress's do: ${fallbacks}.`, "")}

${wrap(`theme.json options: up to ${MAX_THEME_OPTIONS} switches and choices, each written as {"name": "photoSide", "label": "Photo side", "values": ["left", "right"]}, or with "values": [false, true] for a switch. Templates read them as {{options.<name>}}. Appearance › Style shows a switch or a choice for each, and the first value is the default. A choice's values are shown as words: wide-photo reads Wide photo.`, "")}

${wrap("theme.json style: the colours and parts Appearance › Style offers. Leave it out and Style offers the accents and the two fonts. theme.json next to this file has a full one. It has two fields:", "")}

palette     ${wrap('The theme\'s colours, in the order Style shows them. Each has an id, a name, vars (the CSS variables your stylesheet reads it from), light and dark (one colour for each mode the theme draws, written like "#C2410C") and, for one that sits behind More colours, "more": true. The two colours must be the ones your stylesheet draws. Call the background page, the text text and the accent accent: Import palette looks for those ids.', "            ")}
parts       ${wrap('The parts of a page an owner can change apart from the palette. Each key is one of the ids below. swatch is the palette colour the part follows, on is the one behind it, which Kaku checks its contrast against, and name replaces Kaku\'s name for the part. A part that sets type has type: font ("heading", "body" or a family), size (px on a desktop and on a phone), weight, line, letter (em), above and below (px), and smaller, the two sizes of H3 for subheads. List only parts your templates have.', "            ")}

${wrap("Kaku writes what an owner changes into the small stylesheet after yours, as your variables and as rules for the elements below. A template that uses these class names gets the controls. A variable that no rule reads, or a colour written into a rule instead of a variable, makes a control that does nothing.", "")}

${stylePartLines()}

${wrap(`theme.json layouts: a layout that never draws a detail lists it in "hides", for posts or for projects: "hides": {"post": ["covers", "excerpts"]}. The details are ${LAYOUT_DETAILS.join(", ")}; on a project they are its icon, its one-line description and its status. Appearance leaves out their checkboxes.`, "")}

${wrap("A stylesheet loads only the theme's own files: url() must name a file under assets/, written relative to the stylesheet, and @import is refused. Scripts under assets/scripts load on every page with defer; an uploaded theme's scripts load only once the owner turns them on, and every theme works without them. Kaku's own image-frames script runs on pages holding a loading frame (class shot): it adds the class js to <html>, loaded to each picture that has arrived, and data-failed with the description to the frame of a picture that failed. Kaku also adds a small stylesheet of CSS variables from Style settings: --accent, --accent-on-dark, --font-heading and --font-body. The <html> element carries data-mode, data-text-size, data-menu and data-rounded.", "")}

${wrap("Code blocks that name a language are coloured when the site is built: the code element carries class=\"language-<id> hljs\" and spans with highlight.js classes (hljs-keyword, hljs-string, hljs-number, hljs-title, hljs-type, hljs-comment and others). Kaku's own themes colour them with a shared code.css that reads --code-keyword, --code-string, --code-number, --code-title, --code-type, --code-comment and --code-deleted; a theme without it shows the code in its text colour.", "")}


TEMPLATES

base.html is the frame around every page: the header, the menus and the footer. It places the page
itself with {{content}}. Kaku writes the document head and the <body> element; base.html holds
what goes inside <body>.

{{entry.title}}              places a value, escaped for HTML. A value with no match prints
                             nothing. Only values Kaku marks as HTML (such as entry.html and
                             content) are placed as they are; escaping cannot be switched off.
{{#if entry.cover}}…{{else}}…{{/if}}
                             places its first part when the value is set (not empty, not false,
                             not 0, not an empty list), else the part after {{else}}
{{#unless x}}…{{/unless}}    the opposite of {{#if}}
{{#each list.entries}}…{{else}}…{{/each}}
                             repeats its part for each item of a list, or places the {{else}} part
                             when the list is empty. Inside, names are looked up on the item first,
                             then outwards, so {{title}} is the item's title and {{site.title}}
                             still works. {{this}} is the item itself. @index counts from 0;
                             @first and @last are true on the first and last item.
{{notFound.sections.1}}      a number picks one item of a list, counting from 0
{{> card}}                   places templates/partials/card.html, with the same data
{{> kaku/comments}}          places one of the parts Kaku draws (below)

There are no expressions and no other helpers. A line holding only a block tag or a partial
leaves no blank line behind.

${wrap("Placeholders go between tags or inside quoted attribute values. A placeholder cannot be part of a tag name, an attribute name, an unquoted value, a style attribute or an HTML comment. In a link attribute (href, src, srcset, action and the like) a value that is not a safe address, such as javascript:, prints nothing. Templates cannot hold <script>, <style>, <iframe>, <object>, <embed>, <base>, <meta> or <link> elements, event handler attributes such as onclick, or javascript: links; a theme's scripts go in assets/scripts.", "")}


HELPERS

{{date entry.publishedAt}}            the site's date format, such as 18 December 2026
{{date entry.publishedAt "short"}}    18 Dec 2026; the forms are ${DATE_FORMS.map((form) => `"${form}"`).join(", ")}
                                      ("month-day" is 18 Dec, "year" is 2026, "iso" the date as stored)
{{asset "images/logo.png"}}           the address of a file under assets/
{{first-letter entry.title}}          the first letter, for a drop cap or a letter tile
{{plural list.total "post" "posts"}}  1 post, 14 posts


KAKU'S PARTS

${wrap("These carry security or privacy rules, so Kaku writes their markup and a theme places and styles them. Their class names stay the same from one version of Kaku to the next.", "")}

${KAKU_PARTS.map((part) => `{{> kaku/${part}}}\n    ${wrap(PART_NOTES[part], "    ")}`).join("\n")}


BODY CLASSES

${wrap("Kaku sets the <body> classes: view-home on the home page; view-entry on posts, pages, projects and notes, with width-standard, width-wide or width-full on pages; view-list on section lists, the notes list, tag pages, author pages, the search page and the 404 page, with layout-wide on a list of posts drawn in a photo layout.", "")}


LIMITS

A template file holds at most ${MAX_TEMPLATE_CHARS} characters. Blocks nest at most ${MAX_NESTING_DEPTH} deep, and
partials at most ${MAX_PARTIAL_DEPTH} deep. A page renders to at most ${MAX_OUTPUT_CHARS} characters, in at most
${MAX_RENDER_STEPS} steps. Templates are checked when a theme is built or uploaded, and each mistake is
reported with its file, line and column.


FIELDS

${wrap("Each field is listed with its kind: text, html (placed as it is), number, boolean (for {{#if}}), date (format it with the date helper), url, group (a set of fields) or list (for {{#each}}). The fields theme options and layouts add are those of the starter theme.", "")}

${templateSection("Every template", { ...base, about: "These fields reach every template, base.html included.", fields: Object.fromEntries(Object.entries(base.fields).filter(([name]) => COMMON.includes(name))) }, [])}

${templateSection("base.html", base, COMMON)}

${sections.map(([title, name]) => templateSection(title, templateSchema(name, manifest), COMMON)).join("\n\n")}

${templateSection("An entry", { type: "object", about: "A post, page, project or note, wherever a template receives one: entry, related.older, each item of list.entries, and so on. The fields are named from the entry itself, as entry.title on a post page or title inside {{#each list.entries}}.", fields: { entry: { ...entrySchema("The entry."), entry: false } } }, [])}
`;
}
