// Reads an uploaded theme for a render. The site version and the previews draw it through the same
// template path as a bundled theme (templateTheme); only where the bundle comes from differs. A
// version's bundle never changes, so each isolate keeps the last few it read.

import type { Theme } from "../render/types";
import { templateTheme } from "../theme-format/theme";
import type { ThemeBundle } from "../theme-format/compile";
import { bundleKey, fileForSource, fileKey, parseUploadedThemeKey, UPLOADED_THEME_PREFIX, type UploadedThemeRef } from "./keys";

/** Reads one file by its source address; the same loader a build copies theme fonts and pictures with. */
export type SourceLoader = (source: string) => Promise<Uint8Array | null>;

const CACHED_BUNDLES = 4;
const bundles = new Map<string, ThemeBundle>();

/** The address a loader reads a version's bundle from. It is never served: fileForSource refuses it. */
export const bundleSource = (ref: UploadedThemeRef): string => `${UPLOADED_THEME_PREFIX}${ref.themeId}/${ref.versionId}/bundle.json`;

const BUNDLE_SOURCE = /^\/_kaku\/uploaded-themes\/([0-9a-f]{32})\/([0-9a-f]{32})\/bundle\.json$/;
const SCRIPT_SOURCE = /^\/_kaku\/uploaded-themes\/([0-9a-f]{32})\/([0-9a-f]{32})\/(assets\/scripts\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.js)$/;

/**
 * The R2 key a build or preview may read for a source address: a bundle, a script, a picture, a font or
 * the screenshot of an uploaded theme. Null when the address is not one.
 */
export function loaderKeyForSource(source: string): string | null {
  const bundle = BUNDLE_SOURCE.exec(source);
  if (bundle) return bundleKey({ themeId: bundle[1]!, versionId: bundle[2]! });
  const script = SCRIPT_SOURCE.exec(source);
  if (script) return fileKey({ themeId: script[1]!, versionId: script[2]! }, script[3]!);
  const file = fileForSource(source);
  return file ? fileKey(file.ref, file.path) : null;
}

async function readBundle(ref: UploadedThemeRef, load: SourceLoader): Promise<ThemeBundle | null> {
  const cached = bundles.get(ref.versionId);
  if (cached) return cached;
  const bytes = await load(bundleSource(ref));
  if (!bytes) return null;
  const bundle = JSON.parse(new TextDecoder().decode(bytes)) as ThemeBundle;
  if (bundles.size >= CACHED_BUNDLES) bundles.delete(bundles.keys().next().value!);
  bundles.set(ref.versionId, bundle);
  return bundle;
}

/**
 * The bundle with its scripts left out of both the script list and the assets, so a site version
 * neither loads nor holds a copy of a script its owner has not turned on.
 */
function withoutScripts(bundle: ThemeBundle): ThemeBundle {
  const scripts = new Set(bundle.scripts);
  return { ...bundle, scripts: [], assets: Object.fromEntries(Object.entries(bundle.assets).filter(([path]) => !scripts.has(path))) };
}

/**
 * The uploaded theme a setting value names, or null for a bundled theme's name or a version whose files
 * are gone (the caller then falls back the way themeFor does). `scriptsOn` lists the uploaded themes
 * whose owner turned their scripts on; for any other the bundle carries no scripts, so whatever loads
 * theme scripts finds none.
 */
export async function loadUploadedTheme(key: string, load: SourceLoader, scriptsOn: readonly string[]): Promise<Theme | null> {
  const ref = parseUploadedThemeKey(key);
  if (!ref) return null;
  const bundle = await readBundle(ref, load);
  if (!bundle) return null;
  return templateTheme(scriptsOn.includes(ref.themeId) ? bundle : withoutScripts(bundle));
}

/** The source of one of a version's scripts, for the loader that copies theme scripts into a site version. */
export const scriptSource = (key: string, path: string): string | null => {
  const ref = parseUploadedThemeKey(key);
  return ref ? `${UPLOADED_THEME_PREFIX}${ref.themeId}/${ref.versionId}/assets/${path}` : null;
};
