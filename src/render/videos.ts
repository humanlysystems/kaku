// Which video services the site's pages embed. The renderer, the Publisher and the admin's "What the
// policy covers" all ask here, so the privacy policy and the admin give the same answer.

import { VIMEO_PLAYER, YOUTUBE_PLAYER } from "../lib/video-links";
import { hasOwnPage, parseFields } from "./entry-fields";
import type { PublicationData } from "./input";
import { renderMarkdown } from "./markdown";

export interface VideoServices {
  youtube: boolean;
  vimeo: boolean;
}

/** A body that names neither service cannot embed one, so most are never rendered here. */
const MENTIONS_A_SERVICE = /youtu|vimeo/i;

/** The services a Markdown body embeds. A link inside a sentence or typed HTML is not an embed. */
export function videosInMarkdown(markdown: string): VideoServices {
  if (!MENTIONS_A_SERVICE.test(markdown)) return { youtube: false, vimeo: false };
  const body = renderMarkdown(markdown, () => null).html.toString();
  return { youtube: body.includes(`<iframe src="${YOUTUBE_PLAYER}`), vimeo: body.includes(`<iframe src="${VIMEO_PLAYER}`) };
}

export const mergeVideos = (left: VideoServices, right: VideoServices): VideoServices => ({ youtube: left.youtube || right.youtube, vimeo: left.vimeo || right.vimeo });

/** The services that published entries with a page of their own embed. */
export const publishedVideos = (publications: readonly Pick<PublicationData, "type" | "fields_json" | "body_md">[]): VideoServices =>
  publications
    .filter((publication) => hasOwnPage({ type: publication.type, fields: parseFields(publication.fields_json) }))
    .map((publication) => videosInMarkdown(publication.body_md))
    .reduce(mergeVideos, { youtube: false, vimeo: false });
