// Reads the colours out of a Coolors link and suggests where they fit. The palette is written in the
// link itself, so nothing is ever fetched and nothing is sent to Coolors.

import type { ModeColours, SwatchColour, ThemeStyle } from "../../../src/render/theme-style";
import { contrast, hsv, SMALL_TEXT } from "./style-colours";
import type { StyleEditor } from "./style-editor";

export const EXAMPLE_LINK = "https://coolors.co/606c38-283618-fefae0-dda15e-bc6c25";
export const MAX_IMPORTED = 20;
const HOSTS = ["coolors.co", "www.coolors.co"];
const PALETTE_PATH = new RegExp(`^/(?:palette/)?([0-9a-f]{6}(?:-[0-9a-f]{6}){0,${MAX_IMPORTED - 1}})/?$`, "i");

/** The colours of a Coolors link in their own order, repeats included, or what is wrong with it. */
export function readLink(text: string): { colours: string[] } | { error: string } {
  const typed = text.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return { error: "That is not a web address. Copy the link from the address bar on Coolors." };
  }
  if (url.protocol !== "https:" || !HOSTS.includes(url.hostname) || url.port || url.username || url.password) return { error: "Only links to coolors.co work here." };
  const colours = PALETTE_PATH.exec(url.pathname)?.[1];
  return colours ? { colours: colours.split("-").map((hex) => `#${hex.toUpperCase()}`) } : { error: "This Coolors link has no colours in it. Open a palette there first, then copy its link." };
}

/** An imported colour. The id stays when the colour is changed or moved, so what uses it stays with it. */
export interface Imported {
  id: string;
  hex: string;
}
/** Which imported colour each swatch of the theme takes, by swatch id. A swatch that is missing keeps its colour. */
export type Roles = Record<string, string>;

/** The swatches an import can fill: the ones shown at first, and the search highlight. */
export const importRoles = ({ palette }: ThemeStyle): string[] => palette.filter(({ id, more }) => !more || id === "mark").map(({ id }) => id);

/** Main text needs more than the least that reads. */
const MAIN_TEXT = 7;
/** How far an imported colour may be from a surface's own lightness and still stand in for it, on the same scale. */
const SURFACE_REACH = 0.25;
/** From 0 for black to 1 for white, in steps the eye sees as even (CIE L*). */
const lightness = (hex: string): number => Math.max(0, 1.16 * Math.cbrt(1.05 / contrast(hex, "#FFFFFF") - 0.05) - 0.16);
/** Between two surfaces, where white and black text read equally well. */
const isDark = (hex: string): boolean => contrast(hex, "#FFFFFF") > contrast(hex, "#000000");

/**
 * Suggests which imported colour suits which swatch: by how light it is, how well it reads on the
 * surface behind it and what the theme used there. A swatch with no good match keeps its colour, and
 * so not every imported colour finds a place. The suggestion is tried on the draft: a new surface that
 * makes some other text hard to read, or a text that does not read on all it stands on, is left as it was.
 */
export function suggestRoles(editor: StyleEditor, swatches: readonly Imported[]): Roles {
  const order = importRoles(editor.style!);
  // Swatches the panel does not list stay as they are.
  const kept = new Set(editor.style!.palette.map(({ id }) => id).filter((id) => !order.includes(id)));
  for (;;) {
    const roles = matchRoles(editor, swatches, kept);
    const before = editor.snapshot();
    editor.setPalette(paletteFrom(order, roles, swatches), false);
    const harmful = editor.hardToRead().flatMap(({ part, groundSwatch }) => [groundSwatch, editor.sourceOf(part.id).swatch ?? ""].find((id) => id in roles) ?? []);
    editor.restore(before);
    if (!harmful.length) return roles;
    for (const id of harmful) kept.add(id);
  }
}

/** One round of matching. The swatches in `kept` stay as they are. */
function matchRoles(editor: StyleEditor, swatches: readonly Imported[], kept: ReadonlySet<string>): Roles {
  const style = editor.style!;
  const roles: Roles = {};
  const has = (id: string) => style.palette.some((swatch) => swatch.id === id);
  const colourOf = (id: string): string => swatches.find((one) => one.id === roles[id])?.hex ?? editor.colourOf(id);
  const strongest = (list: Imported[]) => [...list].sort((a, b) => hsv(b.hex)[1] - hsv(a.hex)[1])[0];
  const put = (role: string, found: Imported | undefined) => {
    if (!found || !has(role) || kept.has(role)) return undefined;
    roles[role] = found.id;
    return found;
  };
  // A theme of two colours writes in its accent, and one with cards on a table has no swatch called page.
  const mainText = has("text") ? "text" : "accent";
  const pageSwatch = style.parts.page?.swatch ?? "page";
  /** The surface a swatch's texts stand on. */
  const groundOf = (id: string): string => Object.values(style.parts).find((part) => part.swatch === id && part.on)?.on ?? pageSwatch;

  // Surfaces first, each from the imported colours on its own side of light and dark.
  const surfaces = [...new Set(["page", ...Object.values(style.parts).flatMap((part) => (part.on ? [part.on] : []))])].filter((id) => has(id) && !["button", "accent"].includes(id));
  for (const id of surfaces) {
    const own = editor.colourOf(id);
    const [nearest] = swatches.filter((one) => isDark(one.hex) === isDark(own)).sort((a, b) => Math.abs(lightness(a.hex) - lightness(own)) - Math.abs(lightness(b.hex) - lightness(own)));
    if (nearest && Math.abs(lightness(nearest.hex) - lightness(own)) <= SURFACE_REACH) put(id, nearest);
  }

  const onSurface = (id: string) => colourOf(groundOf(id));
  const isSurface = (one: Imported) => surfaces.some((id) => roles[id] === one.id);
  const text = put(mainText, [...swatches].sort((a, b) => contrast(b.hex, onSurface(mainText)) - contrast(a.hex, onSurface(mainText))).find((one) => contrast(one.hex, onSurface(mainText)) >= MAIN_TEXT));
  const accent = mainText === "accent" ? text : put("accent", strongest(swatches.filter((one) => one !== text && !isSurface(one) && contrast(one.hex, onSurface("accent")) >= SMALL_TEXT)));

  // The other texts: links go with the accent, and one that no longer reads takes the main text's colour.
  const texts = [...new Set(Object.values(style.parts).flatMap((part) => (part.on ? [part.swatch] : [])))].filter((id) => !["text", "accent", "buttonText"].includes(id) && !surfaces.includes(id));
  for (const id of texts) {
    const wanted = id === "link" ? accent : editor.colourOf(id) === editor.colourOf(mainText) ? text : undefined;
    const reads = (hex: string) => contrast(hex, onSurface(id)) >= SMALL_TEXT;
    if (wanted && reads(wanted.hex)) put(id, wanted);
    else if (!reads(editor.colourOf(id)) && text && reads(text.hex)) put(id, text);
  }

  if (has("button")) {
    const isAccent = editor.colourOf("button") === editor.colourOf("accent");
    put("button", isAccent ? (accent ?? text) : text);
  }
  if (has("buttonText")) {
    const behind = colourOf(groundOf("buttonText"));
    const best = [...swatches].sort((a, b) => contrast(b.hex, behind) - contrast(a.hex, behind))[0];
    if (best && contrast(best.hex, behind) >= SMALL_TEXT) put("buttonText", best);
    // A button nothing reads on stays as it was, with its text.
    else if (contrast(editor.colourOf("buttonText"), behind) < SMALL_TEXT) delete roles.button;
  }
  put("mark", strongest(swatches.filter((one) => one !== text && one !== accent && one.id !== roles[pageSwatch] && contrast(one.hex, colourOf(mainText)) >= SMALL_TEXT)));
  return roles;
}

/** The palette for the roles. Swatches that take one imported colour stay linked: the later ones follow the first. */
export function paletteFrom(order: readonly string[], roles: Roles, swatches: readonly Imported[]): ModeColours["palette"] {
  const first = new Map<string, string>();
  return Object.fromEntries(
    order.flatMap((role): [string, SwatchColour][] => {
      const colour = swatches.find((one) => one.id === roles[role]);
      if (!colour) return [];
      const leader = first.get(colour.id);
      if (leader) return [[role, { swatch: leader }]];
      first.set(colour.id, role);
      return [[role, colour.hex]];
    }),
  );
}
