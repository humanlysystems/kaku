// The Style tab's view of the draft: which colour and type each part of the page has now, where it
// comes from, and one Undo step per change. It holds no elements, so tests can use it without a page.
// The colours and rules themselves come from src/render/theme-style.ts, as they do on the site.

import { DEVICE_FONTS, KAKU_FONTS } from "../../../src/fonts/catalogue";
import { STYLE_PART_GROUPS, STYLE_PARTS, type StylePart, type StylePartId } from "../../../src/render/style-parts";
import { type ModeColours, type PaletteColour, type PartStyle, type PartType, type StyleChoices, type StyleMode, type ThemeStyle, type TypeChoice, withoutEmptyStyles } from "../../../src/render/theme-style";
import { fitThemeOptions } from "../../../src/render/theme-options";
import { contrast, OUTLINE, SMALL_TEXT } from "./style-colours";
import type { AppearanceSettings, AppearanceStore } from "./appearance-state";
import type { ThemeDefinition } from "./appearance-themes";

/** The settings the Style tab changes, which Undo takes back. */
const STYLE_KEYS = ["mode", "accent", "headingFont", "bodyFont", "textSize", "textAlign", "roundedImages", "photos", "styles", "themeOptions"] as const satisfies (keyof AppearanceSettings)[];
type StyleSnapshot = Pick<AppearanceSettings, (typeof STYLE_KEYS)[number]>;
const UNDO_STEPS = 60;

/** A part of the page as this theme has it. */
export interface Part extends StylePart, PartStyle {
  id: StylePartId;
  name: string;
}
export interface Source {
  hex: string;
  /** The swatch the part follows; missing for a colour of its own. */
  swatch?: string;
  label: string;
  /** The part it takes its colour from while it has none of its own. */
  follows?: StylePartId;
}
/** What an outline is drawn on, and the text in front of a background. The plain button is not here: its text is checked on it. */
const PARTNERS: Partial<Record<StylePartId, StylePartId>> = { focus: "page", fieldFocus: "fields", fillHover: "label", found: "paragraphs" };

export interface HardToRead {
  part: Part;
  ratio: number;
  /** The contrast it takes: small text and an outline differ. */
  needs: number;
  /** The colour behind the text or the outline, and its name. For a background, the text on it. */
  ground: string;
  groundName: string;
  groundSwatch: string;
}

const NONE: ModeColours = { palette: {}, parts: {} };
const snapshotOf = (settings: AppearanceSettings): StyleSnapshot => structuredClone(Object.fromEntries(STYLE_KEYS.map((key) => [key, settings[key]])) as unknown as StyleSnapshot);

/** What the accent swatch shows before it has a colour of its own: the chosen preset, or its shade on dark. */
const accentIn = (theme: ThemeDefinition, accent: string, mode: StyleMode): string => ((mode === "dark" && theme.modes.length > 1 ? theme.accentsOnDark[accent.toUpperCase()] : undefined) ?? accent).toUpperCase();

/** The colours of one theme with what an owner chose in it: the screen reads the open theme, and Copy styles any other. */
export class StyleReader {
  constructor(
    readonly theme: ThemeDefinition,
    readonly settings: () => Pick<AppearanceSettings, "accent" | "styles" | "headingFont" | "bodyFont">,
  ) {}

  get style(): ThemeStyle | undefined {
    return this.theme.style;
  }

  nameOf = (id: StylePartId): string => this.style?.parts[id]?.name ?? STYLE_PARTS[id].name;
  swatch = (id: string): PaletteColour => this.style!.palette.find((swatch) => swatch.id === id)!;
  coloursIn = (mode: StyleMode): ModeColours => this.settings().styles?.[mode] ?? NONE;

  /** The author's colour for a swatch. `accent` is the preset it is read with. */
  originalIn(id: string, mode: StyleMode, accent = this.theme.accents[0]!.value): string {
    const own = this.swatch(id)[mode] ?? "#000000";
    // Only a swatch that draws the accent setting itself follows the presets.
    return id === "accent" && own === accentIn(this.theme, this.theme.accents[0]!.value, mode) ? accentIn(this.theme, accent, mode) : own;
  }

  colourIn(id: string, mode: StyleMode): string {
    const { palette } = this.coloursIn(mode);
    const own = palette[id];
    if (typeof own === "string") return own;
    const followed = own ? own.swatch : id;
    const colour = palette[followed];
    return typeof colour === "string" ? colour : this.originalIn(followed, mode, this.settings().accent);
  }

  /** A part's colour: its own, the swatch it was given, or the swatch the theme gives it. */
  sourceIn(id: StylePartId, mode: StyleMode): Source {
    const own = this.coloursIn(mode).parts[id];
    if (own && "colour" in own) return { hex: own.colour, label: `Own colour ${own.colour}` };
    const follows = STYLE_PARTS[id].follows as StylePartId | undefined;
    if (!own && follows && this.style!.parts[follows]) return { ...this.sourceIn(follows, mode), label: `Same as ${this.nameOf(follows)}`, follows };
    const swatch = own?.swatch ?? this.style!.parts[id]!.swatch;
    return { hex: this.colourIn(swatch, mode), swatch, label: this.swatch(swatch).name };
  }
}

export class StyleEditor extends StyleReader {
  /** Which of the two palettes the controls change while the site follows each visitor's setting. */
  editing: StyleMode = "light";

  constructor(readonly store: AppearanceStore) {
    super(store.theme, () => store.appearance);
  }

  get mode(): StyleMode {
    const { mode } = this.store.appearance;
    return mode === "auto" ? this.editing : mode;
  }

  /** The parts this theme has, in the groups Advanced shows. A group with nothing in it is left out. */
  readonly groups: { name: string; parts: Part[] }[] = Object.entries(STYLE_PART_GROUPS).flatMap(([name, group]) => {
    const parts = (Object.keys(group) as StylePartId[]).flatMap((id) => {
      const mine = this.style?.parts[id];
      return mine ? [{ ...STYLE_PARTS[id], ...mine, id, name: this.nameOf(id) }] : [];
    });
    return parts.length ? [{ name, parts }] : [];
  });
  readonly parts: Part[] = this.groups.flatMap((group) => group.parts);
  part = (id: StylePartId): Part => this.parts.find((part) => part.id === id)!;

  colourOf = (id: string): string => this.colourIn(id, this.mode);
  originalOf = (id: string): string => this.originalIn(id, this.mode);
  sourceOf = (id: StylePartId): Source => this.sourceIn(id, this.mode);
  /** The colour a swatch had when the screen was last saved, for Before and now. */
  savedColourOf(id: string): string {
    const saved = this.store.saved.appearance;
    return saved.theme === this.theme.name ? new StyleReader(this.theme, () => saved).colourIn(id, this.mode) : this.originalOf(id);
  }
  /** The swatch another swatch follows since both took one imported colour. */
  followedBy(id: string): string | undefined {
    const own = this.coloursIn(this.mode).palette[id];
    return typeof own === "object" ? own.swatch : undefined;
  }

  /* Changing the draft. */

  private get history() {
    return this.store.styleHistory;
  }
  get canUndo(): boolean {
    return this.history.done.length > 0;
  }
  get canRedo(): boolean {
    return this.history.undone.length > 0;
  }

  /** Starts one Undo step. A drag calls it once, when it begins. */
  begin(): void {
    this.history.done.push(snapshotOf(this.store.appearance));
    if (this.history.done.length > UNDO_STEPS) this.history.done.shift();
    this.history.undone = [];
  }
  /** Runs one change as one Undo step. */
  change(work: () => void): void {
    this.begin();
    work();
    this.store.changed();
  }
  undo = (): void => this.travel(this.history.done, this.history.undone);
  redo = (): void => this.travel(this.history.undone, this.history.done);
  private travel(from: object[], to: object[]): void {
    const next = from.pop();
    if (!next) return;
    to.push(snapshotOf(this.store.appearance));
    this.restore(next as StyleSnapshot);
    this.store.changed();
  }
  snapshot = (): StyleSnapshot => snapshotOf(this.store.appearance);
  restore(snapshot: StyleSnapshot): void {
    Object.assign(this.store.appearance, structuredClone(snapshot));
    for (const key of ["styles", "themeOptions"] as const) if (snapshot[key] === undefined) delete this.store.appearance[key];
  }
  /** Puts what a panel tried out into the draft as one Undo step after `before`. */
  keepAsOneStep(before: StyleSnapshot): void {
    const after = this.snapshot();
    this.restore(before);
    this.change(() => this.restore(after));
  }

  /** The styles to write into; leaves none stored once a change empties them. */
  private edit(work: (styles: StyleChoices) => void): void {
    const { appearance } = this.store;
    const styles = structuredClone(appearance.styles ?? {});
    work(styles);
    const kept = withoutEmptyStyles(styles);
    if (kept) appearance.styles = kept;
    else delete appearance.styles;
  }
  private editColours(work: (colours: ModeColours) => void, mode = this.mode): void {
    this.edit((styles) => {
      const colours = (styles[mode] ??= { palette: {}, parts: {} });
      colours.palette ??= {};
      colours.parts ??= {};
      work(colours);
    });
  }

  setSwatch = (id: string, hex: string): void => this.editColours(({ palette }) => (palette[id] = hex));
  resetSwatch(id: string): void {
    if (id === "accent") this.store.appearance.accent = this.theme.accents[0]!.value;
    this.editColours(({ palette }) => delete palette[id]);
  }
  /** One of the theme's own accents, which the theme shades for dark pages itself. */
  usePreset(accent: string): void {
    this.store.appearance.accent = accent;
    this.editColours(({ palette }) => delete palette.accent);
  }
  setPart = (id: StylePartId, hex: string): void => this.editColours(({ parts }) => (parts[id] = { colour: hex }));
  followSwatch(id: StylePartId, swatch = this.style!.parts[id]!.swatch): void {
    // A part that follows another one is linked to a swatch on purpose, the theme's own included.
    this.editColours(({ parts }) => {
      if (swatch === this.style!.parts[id]!.swatch && !STYLE_PARTS[id].follows) delete parts[id];
      else parts[id] = { swatch };
    });
  }
  /** Gives a part back the colour of the part it follows. */
  followPart = (id: StylePartId): void => this.editColours(({ parts }) => delete parts[id]);
  setPalette = (palette: ModeColours["palette"], replaceParts: boolean): void =>
    this.editColours((colours) => {
      Object.assign(colours.palette, palette);
      // Following goes one step only: a swatch whose leader now follows another one follows that one too.
      for (const [id, colour] of Object.entries(colours.palette)) {
        const next = typeof colour === "object" ? colours.palette[colour.swatch] : undefined;
        if (typeof next === "object") colours.palette[id] = { ...next };
      }
      if (replaceParts) colours.parts = {};
    });
  /** Everything one mode holds, without the entries that say what the theme says anyway. */
  replaceColours(mode: StyleMode, { palette, parts }: ModeColours): void {
    const own = Object.fromEntries(Object.entries(palette).filter(([id, colour]) => colour !== this.originalIn(id, mode, this.store.appearance.accent)));
    this.editColours((colours) => Object.assign(colours, { palette: own, parts }), mode);
  }
  /** The mode's original colours, with the first preset. Type stays. */
  resetColours(): void {
    this.store.appearance.accent = this.theme.accents[0]!.value;
    this.edit((styles) => delete styles[this.mode]);
  }
  /** Everything this theme's author set: colours, fonts, sizes and spacing. */
  resetAll(): void {
    this.store.appearance = this.asTheAuthorMadeIt();
  }
  /** One of the options the theme declares. The theme's own value is not stored. */
  setOption(name: string, value: string | boolean): void {
    const { appearance } = this.store;
    const options = fitThemeOptions({ ...appearance.themeOptions, [name]: value }, this.theme.options);
    if (options) appearance.themeOptions = options;
    else delete appearance.themeOptions;
  }
  /** The draft with everything `resetAll` gives back. */
  asTheAuthorMadeIt(): AppearanceSettings {
    const { styles: _styles, themeOptions: _options, ...rest } = this.store.appearance;
    return { ...rest, accent: this.theme.accents[0]!.value, headingFont: this.theme.fonts.heading[0]!, bodyFont: this.theme.fonts.body[0]!, textSize: "medium" };
  }

  typeOf = (id: StylePartId): TypeChoice => this.store.appearance.styles?.type?.[id] ?? {};
  /** The type a part has before it gets its own: the theme's, with what was chosen for the part it follows. */
  drawnTypeOf(id: StylePartId): PartType {
    const drawn = this.style!.parts[id]!.type!;
    const follows = STYLE_PARTS[id].follows as StylePartId | undefined;
    const leader = follows && this.style!.parts[follows]?.type;
    if (!leader) return drawn;
    const { size, font: _font, ...rest } = this.typeOf(follows);
    if (size === undefined) return { ...drawn, ...rest };
    // The smaller element of a pair keeps its proportion, as keptProportions writes it.
    const isSmaller = leader.smaller !== undefined && STYLE_PARTS[follows].selectors.at(-1) === STYLE_PARTS[id].selectors[0];
    const at = (px: number) => Math.round((size * px * 10) / leader.size[0]) / 10;
    return { ...drawn, ...rest, size: isSmaller ? [at(leader.smaller![0]), at(leader.smaller![1])] : [size, at(leader.size[1])] };
  }
  setType<K extends keyof TypeChoice>(id: StylePartId, key: K, value: TypeChoice[K]): void {
    this.edit((styles) => {
      const type = (styles.type ??= {});
      const choice = { ...type[id], [key]: value };
      if (value === undefined) delete choice[key];
      type[id] = choice;
    });
  }
  resetParts(ids: readonly StylePartId[]): void {
    this.editColours(({ parts }) => ids.forEach((id) => delete parts[id]));
    this.edit(({ type }) => ids.forEach((id) => delete type?.[id]));
  }
  isPartChanged = (id: StylePartId): boolean => Boolean(this.coloursIn(this.mode).parts[id]) || Object.keys(this.typeOf(id)).length > 0;

  /** Colours that are not the author's, among the swatches and the parts of the mode shown. */
  get changedColours(): number {
    return this.style!.palette.filter(({ id }) => this.colourOf(id) !== this.originalOf(id)).length + this.ownColours;
  }
  get ownColours(): number {
    return Object.keys(this.coloursIn(this.mode).parts).length;
  }

  /** The family a part is drawn in: its own, or the font setting or fixed family the theme gives it. */
  fontOf(id: StylePartId): string {
    const { headingFont, bodyFont } = this.store.appearance;
    const drawn = this.style!.parts[id]!.type!.font;
    const follows = STYLE_PARTS[id].follows as StylePartId | undefined;
    return this.typeOf(id).font ?? (follows && this.typeOf(follows).font) ?? (drawn === "heading" ? headingFont : drawn === "body" ? bodyFont : drawn);
  }

  /* Reading well. */

  /** The surface behind a part's text. Button text stands on the button and page text on the page, whatever colours those have now. */
  private groundOf(part: Part): { hex: string; original: string; name: string } {
    const on = part.on!;
    const surface = part.id === "label" ? "fill" : on === this.style!.parts.page?.swatch ? "page" : undefined;
    const hasSurface = surface && this.style!.parts[surface]?.swatch === on;
    return { hex: hasSurface ? this.sourceOf(surface).hex : this.colourOf(on), original: this.originalOf(on), name: this.swatch(on).name };
  }
  /** What a part has to stand out from, or null for a part that is fine in any colour. */
  private partnerOf(part: Part): { hex: string; original: string; name: string; swatch: string; needs: number } | null {
    if (part.property === "color") return part.on ? { ...this.groundOf(part), swatch: part.on, needs: SMALL_TEXT } : null;
    const other = PARTNERS[part.id];
    const swatch = other && this.style!.parts[other]?.swatch;
    return other && swatch ? { hex: this.sourceOf(other).hex, original: this.originalOf(swatch), name: this.swatch(swatch).name, swatch, needs: part.property === "outline-color" ? OUTLINE : SMALL_TEXT } : null;
  }
  /** What the draft makes hard to read or to see. What the theme's author drew that way is left to the author. */
  hardToRead(): HardToRead[] {
    return this.parts.flatMap((part) => {
      // A part that has the colour of another one is mended there.
      const partner = this.sourceOf(part.id).follows ? null : this.partnerOf(part);
      if (!partner) return [];
      const { hex: ground, original, name, swatch, needs } = partner;
      const ratio = contrast(this.sourceOf(part.id).hex, ground);
      return ratio >= needs || ratio >= contrast(this.originalOf(part.swatch), original) ? [] : [{ part, ratio, needs, ground, groundName: name, groundSwatch: swatch }];
    });
  }
}

/** The weights a family has, or the two a browser can always draw for one it does not know. */
export function weightsOf(family: string, uploads: AppearanceStore["fonts"]): number[] {
  const upload = uploads.find((font) => font.family === family);
  if (upload) return [400, ...(upload.styles.includes("bold") ? [700] : [])];
  const faces = Object.hasOwn(KAKU_FONTS, family) ? KAKU_FONTS[family]! : [];
  const weights = faces.flatMap(({ weight }) => {
    const [from = 400, to = from] = weight.split(" ").map(Number);
    return [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((one) => one >= from && one <= to);
  });
  return weights.length ? [...new Set(weights)].sort((a, b) => a - b) : [400, 700];
}
export const isDeviceFont = (family: string): boolean => DEVICE_FONTS.includes(family);
