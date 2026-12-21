// The build input: everything one site version shows, read from D1 in a single read transaction and
// stored in R2 next to the site version. Rendering reads only this, so a site version never mixes two
// moments, and Make live can restore exactly what a site version showed.

import type { SettingsGroups } from "../db/settings";
import type { MenuLink } from "./types";

/** An entry as published: the frozen copy stored in entry_publications.data_json. */
export interface PublicationData {
  entryId: string;
  type: "post" | "page" | "project";
  path: string;
  section: string | null;
  title: string;
  subtitle: string;
  body_md: string;
  excerpt: string;
  cover_media_id: string | null;
  seo_title: string;
  seo_description: string;
  preview_title: string;
  preview_description: string;
  fields_json: string;
  pinned: number;
  menu_order: number;
  tags: string[];
  category: string | null;
  author: string;
  published_at: string;
  updated_at: string;
}

export interface MediaInfo {
  id: string;
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
  variants: number[];
  mime: string;
}

export type PublicSettings = Pick<SettingsGroups, "general" | "reading" | "seo" | "appearance">;

export interface BuildInput {
  appliedSeq: number;
  builtAt: string;
  origin: string;
  adminPath: string;
  settings: PublicSettings;
  menus: { header: MenuLink[]; footer: MenuLink[] };
  /** Published entries with the id of the publication each shows. */
  entries: (PublicationData & { publicationId: string })[];
  media: Record<string, MediaInfo>;
  /** Old addresses kept by the entries that used them. */
  redirects: { from: string; entryId: string }[];
}
