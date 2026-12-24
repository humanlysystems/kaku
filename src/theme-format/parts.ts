// The parts Kaku draws for {{> kaku/<name>}}. They carry security or privacy rules (form fields,
// Turnstile, honeypots, plain share links), so a theme places and styles them but never writes their
// markup. The markup is the shared code every bundled theme already uses (themes/shared/).

import type { SafeHtml } from "../lib/html";
import { contentsList } from "../../themes/shared/contents";
import { commentsSection, contactForm, newsletterSignup, type TurnstileTheme } from "../../themes/shared/forms";
import { numberedPagination } from "../../themes/shared/pager";
import { needsShareScript, shareButtons } from "../../themes/shared/share";
import { searchBoxHtml } from "../render/search";
import type { CommentsData, ContentsItem, PageContext, Pagination, ShareData, ThemeManifest } from "../render/types";
import type { KakuPart } from "./types";

/** What the parts of one page draw from, besides the page's context. */
export interface PartInput {
  context: PageContext;
  manifest: ThemeManifest;
  comments?: CommentsData;
  share?: ShareData;
  /** The list's first page and where this page sits, on list and tag pages. */
  pagination?: { base: string; pagination: Pagination };
  /** The post's contents list, on a post that has one. */
  contents?: readonly ContentsItem[];
  /**
   * The search page's results, when a theme without search.html draws it with list.html. The list's
   * pagination slot holds them, since a results page has no pages of its own.
   */
  searchResults?: SafeHtml;
}

/** What drawing the parts of one page has used, for the page's scripts. */
export interface PartState {
  sharesDrawn: number;
  needsShareScript: boolean;
  /** The page drew the search box, whose live results need Kaku's search script. */
  needsSearchScript: boolean;
  /** The page drew a contents list, whose link to the heading being read needs Kaku's contents script. */
  needsContentsScript: boolean;
}

/** A one-mode theme gets the Turnstile widget in that mode; otherwise it follows the site's mode. */
const turnstileTheme = (input: PartInput): TurnstileTheme => (input.manifest.modes.length === 1 ? (input.manifest.modes[0] ?? "auto") : input.context.site.appearance.mode);

export function drawPart(name: KakuPart, input: PartInput, state: PartState): SafeHtml | string {
  switch (name) {
    case "comments":
      return input.comments ? commentsSection(input.context, input.comments, turnstileTheme(input)) : "";
    case "contact-form":
      return input.context.contactForm ? contactForm(input.context.contactForm, turnstileTheme(input)) : "";
    case "newsletter":
      return newsletterSignup(input.context, turnstileTheme(input));
    case "share": {
      if (!input.share?.enabled) return "";
      state.sharesDrawn += 1;
      state.needsShareScript ||= needsShareScript(input.share);
      return shareButtons(input.share, state.sharesDrawn);
    }
    case "pagination":
      if (input.searchResults) return input.searchResults;
      return input.pagination ? numberedPagination(input.pagination.base, input.pagination.pagination) : "";
    case "cookie-notice":
      // The shared core already writes the notice first in <body>, where a keyboard or screen reader
      // meets it before the page (src/render/document.ts), so the part places nothing a second time.
      return "";
    case "search-box": {
      // site.search is set only while search is on and covers at least one kind of entry.
      const search = input.context.site.search;
      if (!search) return "";
      state.needsSearchScript = true;
      return searchBoxHtml(search);
    }
    case "contents": {
      if (!input.contents?.length) return "";
      state.needsContentsScript = true;
      return contentsList(input.contents);
    }
  }
}
