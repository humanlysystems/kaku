// Names for an uploaded theme: the value the appearance setting holds, the R2 keys of its files and
// the address Kaku serves its pictures and fonts at. Both ids are 32 hex characters (randomId), so
// every name here is built from checked parts and never needs escaping.

/** An uploaded theme in the appearance setting: the theme and the exact version a site version uses. */
export type UploadedThemeKey = `uploaded-${string}`;

export interface UploadedThemeRef {
  themeId: string;
  versionId: string;
}

const ID = "[0-9a-f]{32}";
const KEY = new RegExp(`^uploaded-(${ID})-(${ID})$`);

export const uploadedThemeKey = (ref: UploadedThemeRef): UploadedThemeKey => `uploaded-${ref.themeId}-${ref.versionId}`;

/** The theme and version a setting value names, or null when it names a bundled theme or nothing. */
export function parseUploadedThemeKey(value: string): UploadedThemeRef | null {
  const match = KEY.exec(value);
  return match ? { themeId: match[1]!, versionId: match[2]! } : null;
}

/** The name a theme's own choices are kept under: every version of an uploaded theme shares them. */
export const themeChoicesKey = (theme: string): string => parseUploadedThemeKey(theme)?.themeId ?? theme;

export const isUploadedThemeKey = (value: string): value is UploadedThemeKey => KEY.test(value);

/** The R2 folder that holds one version: themes/<theme>/<version>/, as docs/design.md names it. */
export const versionFolder = (ref: UploadedThemeRef): string => `themes/${ref.themeId}/${ref.versionId}/`;

/** The compiled bundle, read when a page is drawn; the templates are never parsed again. */
export const bundleKey = (ref: UploadedThemeRef): string => `${versionFolder(ref)}bundle.json`;
/** The zip as the owner sent it, for Download on the theme's page. */
export const zipKey = (ref: UploadedThemeRef): string => `${versionFolder(ref)}theme.zip`;
/** One file from the theme folder, by its path there, such as assets/fonts/body.woff2 or screenshot.png. */
export const fileKey = (ref: UploadedThemeRef, path: string): string => `${versionFolder(ref)}files/${path}`;

/** Where Kaku serves an uploaded theme's pictures and fonts, and the address a build copies them from. */
export const UPLOADED_THEME_PREFIX = "/_kaku/uploaded-themes/";
export const fileSource = (ref: UploadedThemeRef, path: string): string => `${UPLOADED_THEME_PREFIX}${ref.themeId}/${ref.versionId}/${path}`;

/** A served path: letters, digits, dots, hyphens and underscores in each part, as the theme check allows. */
const SERVED_PATH = /^(?:assets\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*|screenshot\.png)$/;
const SOURCE = new RegExp(`^/_kaku/uploaded-themes/(${ID})/(${ID})/(.+)$`);

/** The theme file an address names, or null when it is not one. Bundles, templates and the zip are never named. */
export function fileForSource(source: string): { ref: UploadedThemeRef; path: string } | null {
  const match = SOURCE.exec(source);
  if (!match || !SERVED_PATH.test(match[3]!)) return null;
  return { ref: { themeId: match[1]!, versionId: match[2]! }, path: match[3]! };
}

/** Download starter theme: Minimal's folder with REFERENCE.txt, zipped by scripts/build-themes.mjs into Kaku's static assets. */
export const STARTER_THEME_PATH = "/_kaku/starter-theme.zip";
