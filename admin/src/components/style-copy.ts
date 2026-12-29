// What Copy styles from… brings into the open theme from another one, and what it has to leave behind.

import { STYLE_PARTS, type StylePartId } from "../../../src/render/style-parts";
import { fitStyles, takesType, type ModeColours, type StyleMode, type TypeChoice } from "../../../src/render/theme-style";
import type { AppearanceStore, ThemeChoices } from "./appearance-state";
import type { ThemeDefinition } from "./appearance-themes";
import { type StyleEditor, StyleReader } from "./style-editor";

export interface CopyChoice {
  colours: boolean;
  type: boolean;
  spacing: boolean;
}

const modesOf = ({ modes }: ThemeDefinition): StyleMode[] => (["light", "dark"] as const).filter((mode) => modes.includes(mode));

/** Whether the owner changed a theme's colours or fonts. */
export const isRestyled = (theme: ThemeDefinition, choices: ThemeChoices | undefined): boolean =>
  choices !== undefined && (choices.styles !== undefined || choices.accent.toUpperCase() !== theme.accents[0]!.value.toUpperCase() || choices.headingFont !== theme.fonts.heading[0] || choices.bodyFont !== theme.fonts.body[0]);

/** Another theme as the owner left it, or as it comes. */
export function donorOf(theme: ThemeDefinition, store: AppearanceStore): StyleReader {
  const choices = store.choicesIn(theme.name) ?? { accent: theme.accents[0]!.value, headingFont: theme.fonts.heading[0]!, bodyFont: theme.fonts.body[0]!, styles: undefined };
  return new StyleReader(theme, () => ({ ...choices, styles: fitStyles(choices.styles, theme.style, () => true) }));
}

/** The donor's colours for one mode: every swatch both have, then the parts that follow another swatch there. */
function coloursFrom(editor: StyleEditor, donor: StyleReader, mode: StyleMode): ModeColours {
  const mine = editor.style!;
  const ids = new Set(mine.palette.map(({ id }) => id));
  const shared = donor.style!.palette.filter(({ id }) => ids.has(id)).map(({ id }) => id);
  const palette = Object.fromEntries(shared.map((id) => [id, donor.colourIn(id, mode)]));
  const parts: ModeColours["parts"] = {};
  for (const [name, part] of Object.entries(mine.parts)) {
    const id = name as StylePartId;
    const theirs = donor.style!.parts[id];
    if (!theirs) continue;
    const { swatch, hex, follows } = donor.sourceIn(id, mode);
    if (follows) continue;
    if (swatch && shared.includes(swatch)) {
      // Another surface behind a text would make its colour mean something else here.
      if ((swatch !== part.swatch || STYLE_PARTS[id].follows) && theirs.on === part.on) parts[id] = { swatch };
    } else if (donor.coloursIn(mode).parts[id]) parts[id] = { colour: hex };
  }
  return { palette, parts };
}

const TYPE_KEYS = ["weight", "line", "letter"] as const;
const SPACE_KEYS = ["above", "below"] as const;

function typeFrom(editor: StyleEditor, donor: StyleReader, want: CopyChoice): void {
  const { appearance } = editor.store;
  const theirs = donor.settings();
  if (want.type) for (const key of ["headingFont", "bodyFont"] as const) if (editor.store.hasFont(theirs[key])) appearance[key] = theirs[key];
  for (const { id, type: mine } of editor.parts) {
    const drawn = donor.style!.parts[id]?.type;
    const chosen: TypeChoice = theirs.styles?.type?.[id] ?? {};
    if (STYLE_PARTS[id].underlined && want.type) editor.setType(id, "underline", chosen.underline);
    if (!mine || !drawn) continue;
    // What a part takes from the one it follows comes along with that one.
    if (STYLE_PARTS[id].follows) {
      if (want.type) for (const key of [...TYPE_KEYS, "size"] as const) editor.setType(id, key, chosen[key]);
      if (want.type) editor.setType(id, "font", chosen.font !== undefined && editor.store.hasFont(chosen.font) ? chosen.font : undefined);
      if (want.spacing && STYLE_PARTS[id].spaced) for (const key of SPACE_KEYS) editor.setType(id, key, chosen[key]);
      continue;
    }
    /** The donor's value, or nothing where this theme draws the part that way anyway. */
    const put = <K extends keyof TypeChoice>(key: K, value: TypeChoice[K], own: TypeChoice[K]) => editor.setType(id, key, value === own ? undefined : value);
    if (want.type) {
      for (const key of TYPE_KEYS) put(key, chosen[key] ?? drawn[key], mine[key]);
      put("size", chosen.size ?? drawn.size[0], mine.size[0]);
      const family = chosen.font ?? (drawn.font === "heading" ? theirs.headingFont : drawn.font === "body" ? theirs.bodyFont : drawn.font);
      editor.setType(id, "font", undefined);
      if (editor.store.hasFont(family) && family !== editor.fontOf(id)) editor.setType(id, "font", family);
    }
    if (want.spacing && STYLE_PARTS[id].spaced) for (const key of SPACE_KEYS) put(key, chosen[key] ?? drawn[key], mine[key]);
  }
}

export function copyStyles(editor: StyleEditor, donor: StyleReader, want: CopyChoice): void {
  if (want.colours) for (const mode of modesOf(editor.theme).filter((one) => modesOf(donor.theme).includes(one))) editor.replaceColours(mode, coloursFrom(editor, donor, mode));
  if (want.type || want.spacing) typeFrom(editor, donor, want);
}

/** What cannot come along, in the owner's words. */
export function leftBehind(editor: StyleEditor, donor: StyleReader, want: CopyChoice): string[] {
  const [here, there] = [editor.theme, donor.theme];
  const found: string[] = [];
  const names = (from: StyleReader, to: StyleReader) => from.style!.palette.filter(({ id }) => !to.style!.palette.some((swatch) => swatch.id === id)).map(({ name }) => name);
  if (want.colours) {
    for (const mode of modesOf(here)) if (!modesOf(there).includes(mode)) found.push(`${mode === "light" ? "Light" : "Dark"} colours: ${there.label} is ${mode === "light" ? "dark" : "light"} only, so ${here.label} keeps its ${mode} palette`);
    for (const mode of modesOf(there)) if (!modesOf(here).includes(mode)) found.push(`Its ${mode} colours: ${here.label} is ${mode === "light" ? "dark" : "light"} only`);
    const [theirs, mine] = [names(donor, editor), names(editor, donor)];
    if (theirs.length) found.push(`${theirs.join(", ")}: ${here.label} has no such ${theirs.length === 1 ? "colour" : "colours"}`);
    if (mine.length) found.push(`${mine.join(", ")}: ${there.label} has no such ${mine.length === 1 ? "colour, so this one stays" : "colours, so these stay"}`);
  }
  if (want.type) {
    const missing = [donor.settings().headingFont, donor.settings().bodyFont].filter((font) => !editor.store.hasFont(font));
    if (missing.length) found.push(`${[...new Set(missing)].join(" and ")}: only ${there.label} has it`);
  }
  if (want.type || want.spacing) {
    const lost = Object.keys(donor.settings().styles?.type ?? {}).filter((id) => !takesType(editor.style!, id));
    if (lost.length) found.push(`Your text settings for ${lost.map((id) => STYLE_PARTS[id as StylePartId].name).join(", ")}: ${here.label} has no such ${lost.length === 1 ? "part" : "parts"}`);
  }
  return found;
}
