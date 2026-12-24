// A theme in the template format, behind the same Theme interface as the themes still written in
// TypeScript, so the renderer draws both kinds the same way while the bundled themes move over.
// Each page renders its own template, then base.html around it with the page in {{content}}.

import type { ListData, NotesHomeBlockData, PageContext, RelatedEntries, RenderedBody, SectionInfo, Theme } from "../render/types";
import { NOTES_PATH } from "../config";
import { templateFileFor, type ThemeBundle } from "./compile";
import { authorPageData, entryPageData, homeData, layoutOf, listPageData, notFoundData, searchPageData, tagPageData, type CommonData } from "./data";
import { drawPart, type PartInput, type PartState } from "./parts";
import { renderTemplate, type RenderEnvironment } from "./render";
import type { TemplateName } from "./schema";

/**
 * The body classes Kaku sets, the way WordPress's body_class and Ghost's {{body_class}} do:
 * view-home, view-entry (with width-<width> on pages), and view-list on lists, tags, author pages,
 * the search page and the 404 page, with layout-wide on a list of posts drawn in a photo layout.
 */
const BODY_CLASS = { home: "view-home", entry: "view-entry", list: "view-list" } as const;

/** A loading frame anywhere in the page: the theme's own around covers, or Kaku's around photos in the text. */
const LOADING_FRAME = /class="shot[" ]/;

function draw(bundle: ThemeBundle, name: TemplateName, data: CommonData, parts: PartInput, bodyClass: string): RenderedBody {
  const { context } = parts;
  const state: PartState = { sharesDrawn: 0, needsShareScript: false, needsSearchScript: false, needsContentsScript: false };
  const environment: RenderEnvironment = {
    partials: bundle.partials,
    helpers: { site: context.site, formatDate: context.formatDate, asset: context.asset },
    kakuPart: (part) => drawPart(part, parts, state),
  };
  const content = renderTemplate(templateFileFor(bundle.templates, name), data, environment);
  const { site, menus, options, page } = data;
  const body = renderTemplate(bundle.templates.base, { site, menus, options, page, content }, environment);
  return {
    body,
    bodyClass,
    ...(state.needsShareScript ? { shareScript: true } : {}),
    ...(state.needsSearchScript ? { searchScript: true } : {}),
    ...(state.needsContentsScript ? { contentsScript: true } : {}),
    ...(LOADING_FRAME.test(body.value) ? { imageFrames: true } : {}),
  };
}

/** The notes list as its template reads it: a section named Notes, drawn in the theme's first layout. */
const NOTES_SECTION: Omit<SectionInfo, "total"> = { path: NOTES_PATH, name: "Notes", sectionDescription: "", type: "post", layout: "", layoutOptions: {}, showCovers: false, showExcerpts: true, showDates: true, feedPath: `${NOTES_PATH}/feed.xml` };

export function templateTheme(bundle: ThemeBundle): Theme {
  const { manifest } = bundle;
  const parts = (context: PageContext, extra: Omit<PartInput, "context" | "manifest"> = {}): PartInput => ({ context, manifest, ...extra });
  const home = (context: PageContext, blocks: NotesHomeBlockData[]) => draw(bundle, "home", homeData(context, manifest, blocks), parts(context), BODY_CLASS.home);
  const notesList = (context: PageContext, list: ListData) =>
    draw(bundle, "notes", listPageData(context, manifest, { ...NOTES_SECTION, total: list.total }, list), parts(context, { pagination: { base: NOTES_PATH, pagination: list.pagination } }), BODY_CLASS.list);
  return {
    manifest,
    css: bundle.css,
    assets: bundle.assets,
    scripts: bundle.scripts,
    home,
    notes: { list: notesList, home },
    entry: (context, entry, related: RelatedEntries) => {
      const bodyClass = entry.type === "page" ? `${BODY_CLASS.entry} width-${entry.pageWidth}` : BODY_CLASS.entry;
      const extra = { ...(related.comments ? { comments: related.comments } : {}), ...(related.share ? { share: related.share } : {}), contents: entry.contents };
      return draw(bundle, entry.type, entryPageData(context, manifest, entry, related), parts(context, extra), bodyClass);
    },
    section: (context, section, list) => {
      const wide = section.type === "post" && layoutOf(manifest, section)?.kind === "photo";
      return draw(bundle, "list", listPageData(context, manifest, section, list), parts(context, { pagination: { base: section.path, pagination: list.pagination } }), wide ? `${BODY_CLASS.list} layout-wide` : BODY_CLASS.list);
    },
    tag: (context, term, list) => draw(bundle, "tag", tagPageData(context, manifest, term, list), parts(context, { pagination: { base: term.path ?? `/tag/${term.slug}`, pagination: list.pagination } }), BODY_CLASS.list),
    notFound: (context) => draw(bundle, "not-found", notFoundData(context, manifest), parts(context), BODY_CLASS.list),
    // A theme without author.html or search.html leaves these out, so site.ts draws those pages its other way.
    ...(bundle.templates.author ? { author: (context, author, list) => draw(bundle, "author", authorPageData(context, manifest, author, list), parts(context, { pagination: { base: author.path, pagination: list.pagination } }), BODY_CLASS.list) } : {}),
    ...(bundle.templates.search ? { search: (context, page) => draw(bundle, "search", searchPageData(context, manifest, page), parts(context), BODY_CLASS.list) } : {}),
  };
}
