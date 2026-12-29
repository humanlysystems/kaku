// Uploaded themes as the admin knows them: what GET /appearance/themes lists (src/api/themes.ts), and
// each current version turned into a ThemeDefinition so the cards, Style, Layouts and the preview treat
// it like a bundled theme. Its card text comes from its own theme.json; Kaku adds nothing of its own.

import { api } from "../api";
import { h } from "../dom";
import { definition, registerUploadedThemes, type ThemeDefinition, type ThemeManifestFile, type ThemeName } from "./appearance-themes";

export interface UploadedVersion {
  id: string;
  key: ThemeName;
  name: string;
  version: string;
  author: string;
  manifest: ThemeManifestFile & { version: string; author: string };
  scripts: { path: string; bytes: number }[];
  /** The screenshot's address, or null when the zip had no screenshot.png. */
  screenshot: string | null;
  fileCount: number;
  bytes: number;
  uploadedAt: string;
  uploadedBy: string;
}

export interface UploadedTheme {
  id: string;
  name: string;
  scriptsEnabled: boolean;
  current: UploadedVersion;
  /** Installed versions, newest first. */
  versions: UploadedVersion[];
}

export interface UploadLimits {
  zipBytes: number;
  files: number;
  extensions: string[];
}

export interface ThemesResponse {
  themes: UploadedTheme[];
  limits?: UploadLimits;
}

/** Where Download starter theme points: a static file the build writes (scripts/build-themes.mjs). */
export const STARTER_THEME_ADDRESS = "/_kaku/starter-theme.zip";

/** The theme category labels, in the filter row's order (THEME_CATEGORIES in src/render/types.ts). */
export const CATEGORY_LABELS: Record<string, string> = {
  minimal: "Minimal",
  editorial: "Editorial",
  magazine: "Magazine",
  fashion: "Fashion",
  portfolio: "Portfolio",
  photography: "Photography",
  travel: "Travel",
  tech: "Tech",
  "art-and-comic": "Art and comic",
};

/** "Photography" from one of theme.json's categories. */
export const categoryLabel = (category: string): string => CATEGORY_LABELS[category] ?? category;

/** "Editorial, Photography" from a theme.json's categories. */
export const kindText = (categories: readonly string[] = []): string => categories.map((category) => CATEGORY_LABELS[category] ?? category).join(", ");

/** An uploaded version as the theme cards draw it. The preview tile uses its default accent on white, since theme.json carries no other colours. */
export function uploadedDefinition(version: UploadedVersion): ThemeDefinition {
  const dark = version.manifest.defaultMode === "dark" || (version.manifest.modes.length === 1 && version.manifest.modes[0] === "dark");
  return definition(version.key, {
    manifest: version.manifest,
    description: `Version ${version.version}, by ${version.author}`,
    homePage: "",
    preview: { background: dark ? "#111111" : "#FFFFFF", ink: dark ? "#F1F1F1" : "#1D1D1F", siteName: "Your Site", sideMenu: version.manifest.menuDefault === "left" || version.manifest.menuDefault === "right" },
    shapes: {},
  });
}

/** Lists the uploaded themes and registers their current versions with the theme list. */
export async function loadUploadedThemes(): Promise<ThemesResponse> {
  const response = await api.get<ThemesResponse>("/appearance/themes");
  useUploadedThemes(response.themes);
  return response;
}

export const useUploadedThemes = (themes: UploadedTheme[]): void => registerUploadedThemes(themes.map((theme) => uploadedDefinition(theme.current)));

/** "1.8 MB" or "640 KB". */
export function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "20 Dec 2026". */
export const dayText = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** A theme's screenshot, in the size theme zips carry. */
export const themeShot = (address: string, label: string, eager = false): HTMLElement => pictureFrame(address, `${label} screenshot`, { width: 1200, height: 800 }, eager);

/**
 * A picture of a theme in a frame of its final size: it shimmers while loading and fades in, and a file
 * that fails leaves the frame showing the theme's name, never the browser's broken-image icon.
 */
export function pictureFrame(address: string, alt: string, size: { width: number; height: number }, eager = false): HTMLElement {
  const image = h("img", { src: address, alt, ...size, decoding: "async", loading: eager ? undefined : "lazy" });
  const frame = h("span", { class: "ap-shot" }, image);
  image.addEventListener("load", () => image.classList.add("loaded"));
  image.addEventListener("error", () => frame.setAttribute("data-failed", image.alt));
  if (image.complete && image.naturalWidth > 0) image.classList.add("loaded");
  return frame;
}
