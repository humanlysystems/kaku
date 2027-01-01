// The menu uses only manifests. Design preparation needs asset paths and
// font families. A single page adds just its template and referenced partials.
import { MEMORY } from "../src/config";
import { THEME_NAMES, type ThemeName } from "../src/db/settings";
import { ByteCache } from "../src/lib/byte-cache";
import { beginWork } from "../src/lib/workload";
import type { Theme } from "../src/render/types";
import type { ThemeBundle } from "../src/theme-format/compile";
import type { TemplateName } from "../src/theme-format/schema";
import { templateTheme } from "../src/theme-format/theme";

interface Paths {
  assets: Record<string, string>;
  stylesheet: string;
  families: string[];
  source: string;
}
export type ThemeStyle = Pick<Theme, "manifest" | "assets" | "css">;
type Metadata = Pick<ThemeBundle, "manifest" | "assets" | "scripts"> & { paths: Paths; bytes: number };
type Program = Pick<ThemeBundle, "templates" | "partials"> & { bytes: number };
const paths = new WeakMap<ThemeStyle, Paths>();
const names = new WeakMap<ThemeStyle, ThemeName>();
const metadata = new ByteCache<Metadata>(MEMORY.themeMetadata, 3, "metadataBytes");
const loaded = new ByteCache<Theme>(MEMORY.themes, 4, "themesBytes");
export const bundledPaths = (theme: ThemeStyle) => paths.get(theme);
export const bundledName = (theme: ThemeStyle) => names.get(theme);
export const isBundled = (name: string): name is ThemeName => THEME_NAMES.some(key => key === name);

async function asset(path: string) {
  const { env } = await import("cloudflare:workers");
  const response = await env.ASSETS.fetch("https://assets.invalid/_kaku/compiled/" + path);
  if (!response.ok) throw Error("Missing compiled theme asset " + path);
  return response;
}

async function details(name: ThemeName) {
  const known = metadata.get(name);
  if (known) return known;
  const response = await asset(name + ".json");
  const data = await response.json<Metadata>();
  metadata.set(name, data, data.bytes * 10 + 512);
  return data;
}

function identify<T extends ThemeStyle>(theme: T, name: ThemeName, data: Metadata) {
  names.set(theme, name);
  paths.set(theme, data.paths);
  return theme;
}

export async function bundledStyle(name: ThemeName, rawCss: boolean): Promise<ThemeStyle> {
  const data = await details(name);
  const css = rawCss ? await (await asset(name + "/source.css")).text() : "";
  return identify({ manifest: data.manifest, assets: data.assets, css }, name, data);
}

export async function themeFor(requested: string, view?: TemplateName): Promise<Theme> {
  const name = isBundled(requested) ? requested : "minimal";
  const key = name + "/" + (view ?? "all");
  const cached = loaded.get(key);
  if (cached) return cached;
  const end = beginWork("decode");
  try {
    const data = await details(name);
    const response = await asset(key + ".json");
    const program = await response.json<Program>();
    const css = view ? "" : await (await asset(name + "/source.css")).text();
    const theme = identify(templateTheme({ ...data, ...program, css }), name, data);
    // Include a charge for metadata even if it outlives its catalogue entry.
    loaded.set(key, theme, program.bytes * 12 + css.length * 2 + data.bytes * 10 + 512);
    return theme;
  } finally {
    end?.();
  }
}
