// Which video services the site's pages embed. The Publisher and the admin's "What the policy covers"
// both ask here, so the privacy policy and the admin give the same answer.

import type { Node } from "prosemirror-model";
import { readBody } from "../content/body";
import { videoLink } from "../lib/video-links";
import { hasOwnPage, parseFields } from "./entry-fields";
import type { PublicationData } from "./input";

export interface VideoServices {
  youtube: boolean;
  vimeo: boolean;
}

/** The services a body embeds. A link to a video inside the text is not an embed. */
export function videosInBody(body: Node): VideoServices {
  const services: VideoServices = { youtube: false, vimeo: false };
  body.descendants((node) => {
    const provider = node.type.name === "embed" ? videoLink(node.attrs.url as string)?.provider : undefined;
    if (provider) services[provider] = true;
  });
  return services;
}

/** A stored body that names neither service cannot embed one, so most are never read here. */
export const videosInStoredBody = (stored: string): VideoServices => (/youtu|vimeo/i.test(stored) ? videosInBody(readBody(stored)) : { youtube: false, vimeo: false });

export const NO_VIDEOS: VideoServices = { youtube: false, vimeo: false };

export const mergeVideos = (left: VideoServices, right: VideoServices): VideoServices => ({ youtube: left.youtube || right.youtube, vimeo: left.vimeo || right.vimeo });

/** The services that published entries with a page of their own embed. */
export const publishedVideos = (publications: readonly Pick<PublicationData, "type" | "fields_json" | "body_json">[]): VideoServices =>
  publications
    .filter((publication) => hasOwnPage({ type: publication.type, fields: parseFields(publication.fields_json) }))
    .map((publication) => videosInStoredBody(publication.body_json))
    .reduce(mergeVideos, NO_VIDEOS);
