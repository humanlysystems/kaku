// What the Appearance tabs edit, kept in one draft so a person can move between Themes, Style, Menus
// and Layouts and save everything with one Save changes. The last saved copy sits beside the draft:
// comparing the two tells what a save sends.

import { isKakuFont } from "../../../src/fonts/catalogue";
import { fitStyles, type StyleChoices } from "../../../src/render/theme-style";
import { themeChoicesKey } from "../../../src/theme-upload/keys";
import { api } from "../api";
import { workChanged } from "../idle";
import { router } from "../router";
import { type MenuItem, type MenuRow, itemsFromRows, rowsFromItems } from "./appearance-menu-model";
import { fitThemeOptions, type ThemeOptionValues } from "../../../src/render/theme-options";
import { changesFrom } from "./settings-save";
import { loadUploadedThemes, type UploadedTheme } from "./uploaded-themes";
import type { SocialNetwork } from "./settings-types";
import { anyLayout, type ColourMode, defaultLayoutOptions, MODE_LABEL, type MenuPlacement, singleModeLabel, type ThemeName, themeByName } from "./appearance-themes";

export interface AppearanceSettings {
  theme: ThemeName;
  mode: ColourMode;
  accent: string;
  headingFont: string;
  bodyFont: string;
  textSize: "small" | "medium" | "large";
  roundedImages: boolean;
  menuPlacement: MenuPlacement;
  footerText: string;
  showCredit: boolean;
  showSocial: boolean;
  textAlign: "left" | "justify";
  photos: PhotoSettings;
  /** The owner's own colours and type for this theme. Left out while the theme is as its author made it. */
  styles?: StyleChoices;
  /** What the owner set of the options this theme declares. Left out while all are at the theme's own values. */
  themeOptions?: ThemeOptionValues;
}

/** Photos in posts, as Appearance › Style › Photos sets them (src/db/settings.ts holds the server's copy). */
export interface PhotoSettings {
  fullScreen: boolean;
  frame: "none" | "thin" | "wide" | "polaroid";
  frameColour: "white" | "cream" | "black" | "accent";
  polaroidCaption: boolean;
}

/** A font uploaded in Your fonts, as GET /appearance/fonts lists it. */
export interface UploadedFont {
  id: string;
  family: string;
  styles: ("regular" | "italic" | "bold")[];
  bytes: number;
}

export interface Section {
  path: string;
  name: string;
  type: "post" | "project";
  layout: string;
  layoutOptions: Record<string, string | number>;
  perPage: number | null;
  showCovers: boolean;
  showExcerpts: boolean;
  showDates: boolean;
}

/** What was chosen in one theme (src/db/settings.ts holds the server's copy). */
export interface ThemeChoices extends Pick<AppearanceSettings, "mode" | "accent" | "headingFont" | "bodyFont" | "styles" | "themeOptions"> {
  layouts: Record<string, Pick<Section, "layout" | "layoutOptions">>;
}

export type MenuLocation = "header" | "footer";

/** As src/content/menu-links.ts answers it. */
export interface MenuLinkProblem {
  url: string;
  state: "moved" | "trash" | "draft" | "draft_again" | "scheduled" | "waiting" | "gone";
  title: string | null;
  to?: string;
}

export interface AppearanceResponse {
  appearance: AppearanceSettings;
  sections: Section[];
  menus: Record<MenuLocation, MenuItem[]>;
  /** The saved links that do not open their page. */
  menuLinks: MenuLinkProblem[];
  /** The site-wide per-page default from Settings › Reading, when the server sends it. */
  postsPerPage?: number;
  /** The networks with a profile in Settings › General. */
  socialNetworks: SocialNetwork[];
  /** What was chosen in each theme used before, by themeChoicesKey. */
  themeChoices: Record<string, ThemeChoices>;
  /** True while nobody has changed the home page from the one the theme sets out. */
  homeFollowsTheme: boolean;
}

const clone = <T>(value: T): T => structuredClone(value);
/** JSON with sorted keys: an undone change leaves the same choices in another order, and that is no change. */
const sorted = (value: unknown): string => JSON.stringify(value, (_key, part: unknown) => (part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
const same = (left: unknown, right: unknown): boolean => sorted(left) === sorted(right);

/** Where the site stands after a save: as saved, being saved, being drawn, or not drawn after all tries. */
export type UpdateStage = "live" | "saving" | "updating" | "failed";

export class AppearanceStore {
  saved: AppearanceResponse;
  appearance: AppearanceSettings;
  sections: Section[];
  menus: Record<MenuLocation, MenuRow[]>;
  /** The section the Layouts preview shows: the one changed last. */
  previewPath: string | null = null;
  /** Uploaded fonts. They are saved on upload and removal, outside the draft. */
  fonts: UploadedFont[] = [];
  /** Uploaded themes. They change on install, roll back and delete, outside the draft. */
  uploadedThemes: UploadedTheme[] = [];
  /** The choices each theme opens with; the draft's own are added as the person tries themes. */
  private themeChoices: Record<string, ThemeChoices>;
  /** Undo and Redo on the Style tab. They belong to one theme, so a change of theme empties them. */
  readonly styleHistory: { done: object[]; undone: object[] } = { done: [], undone: [] };
  stage: UpdateStage = "live";
  /** The update the last save started, which the state beside Save changes follows. */
  job: string | null = null;
  private listeners = new Set<() => void>();

  constructor(data: AppearanceResponse) {
    this.saved = clone(data);
    this.appearance = clone(data.appearance);
    this.sections = clone(data.sections);
    this.themeChoices = clone(data.themeChoices);
    this.menus = { header: rowsFromItems(data.menus.header ?? []), footer: rowsFromItems(data.menus.footer ?? []) };
  }

  static async load(): Promise<AppearanceStore> {
    const [data, uploaded, themes] = await Promise.all([api.get<AppearanceResponse>("/appearance"), api.get<{ fonts: UploadedFont[] }>("/appearance/fonts"), loadUploadedThemes()]);
    const store = new AppearanceStore(data);
    store.fonts = uploaded.fonts;
    store.uploadedThemes = themes.themes;
    return store;
  }

  /** The family names of the uploaded fonts, which the font lists show after the theme's own. */
  uploadedFamilies = (): string[] => this.fonts.map((font) => font.family);

  /** Whether a font can be picked: one Kaku ships, an uploaded one, or one of the theme's own. */
  hasFont = (family: string): boolean => isKakuFont(family) || this.uploadedFamilies().includes(family);

  /** Leaves out what the theme no longer has: the server refuses a swatch, part or option it does not know. */
  private fitStyles(): void {
    const styles = fitStyles(this.appearance.styles, this.theme.style, (family) => this.hasFont(family) || this.theme.fonts.heading.includes(family) || this.theme.fonts.body.includes(family));
    if (styles) this.appearance.styles = styles;
    else delete this.appearance.styles;
    const options = fitThemeOptions(this.appearance.themeOptions, this.theme.options);
    if (options) this.appearance.themeOptions = options;
    else delete this.appearance.themeOptions;
  }

  /** What the owner chose in a theme before, as the draft has it now. */
  choicesIn = (name: ThemeName): ThemeChoices | undefined => this.themeChoices[themeChoicesKey(name)];

  /**
   * Takes a removed font out of the draft too: the server already did so for what is saved. Undo is
   * emptied, since a step back could bring the font into the draft again.
   */
  fontRemoved(font: UploadedFont, saved: AppearanceSettings): void {
    this.fonts = this.fonts.filter((item) => item.id !== font.id);
    this.saved.appearance = clone(saved);
    for (const key of ["headingFont", "bodyFont"] as const) if (this.appearance[key] === font.family) this.appearance[key] = saved[key] === font.family || this.appearance.theme !== saved.theme ? this.theme.fonts[key === "headingFont" ? "heading" : "body"][0]! : saved[key];
    this.fitStyles();
    Object.assign(this.styleHistory, { done: [], undone: [] });
  }

  setStage(stage: UpdateStage): void {
    this.stage = stage;
    this.tellListeners();
  }

  get theme() {
    return themeByName(this.appearance.theme);
  }

  appearanceDirty = (): boolean => !same(this.appearance, this.saved.appearance);
  sectionsDirty = (): boolean => !same(this.sections, this.saved.sections);
  menuDirty = (location: MenuLocation): boolean => !same(itemsFromRows(this.menus[location]), this.saved.menus[location] ?? []);
  dirty = (): boolean => this.appearanceDirty() || this.sectionsDirty() || this.menuDirty("header") || this.menuDirty("footer");

  /** Tabs call this after changing the draft, so the Save button and other listeners update. */
  changed(): void {
    workChanged();
    this.tellListeners();
  }

  private tellListeners(): void {
    for (const listener of this.listeners) listener();
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  /** The draft outlives a tab's drawing, so each redraw drops the listeners of the one before. */
  clearListeners(): void {
    this.listeners.clear();
  }

  /**
   * Picks a theme in the draft. The theme opens with what was chosen in it before, else with its own
   * default layouts, colours and fonts, as the server's settingsInTheme has it. The draft's choices
   * in the theme being left are kept for when the person comes back to it. Everything else stays.
   */
  switchTheme(name: ThemeName): void {
    const settings = this.appearance;
    const { mode, accent, headingFont, bodyFont, styles, themeOptions } = settings;
    const layouts = Object.fromEntries(this.sections.map((section) => [section.path, { layout: section.layout, layoutOptions: clone(section.layoutOptions) }]));
    this.themeChoices[themeChoicesKey(settings.theme)] = { mode, accent, headingFont, bodyFont, ...(styles ? { styles } : {}), ...(themeOptions ? { themeOptions } : {}), layouts };

    const theme = themeByName(name);
    const kept = this.themeChoices[themeChoicesKey(name)];
    // A new version of an uploaded theme may no longer offer a kept choice, and a font may have been removed.
    const font = (list: readonly string[], value: string | undefined) => (value !== undefined && (list.includes(value) || this.hasFont(value)) ? value : list[0]!);
    settings.theme = name;
    settings.mode = kept && theme.modes.includes(kept.mode) ? kept.mode : theme.defaultMode;
    settings.accent = theme.accents.find((item) => item.value.toLowerCase() === kept?.accent.toLowerCase())?.value ?? theme.accents[0]!.value;
    settings.headingFont = font(theme.fonts.heading, kept?.headingFont);
    settings.bodyFont = font(theme.fonts.body, kept?.bodyFont);
    settings.styles = clone(kept?.styles);
    settings.themeOptions = clone(kept?.themeOptions);
    this.fitStyles();
    Object.assign(this.styleHistory, { done: [], undone: [] });
    for (const section of this.sections) {
      const chosen = kept?.layouts[section.path];
      const layout = theme.layouts.find((item) => item.id === chosen?.layout);
      section.layout = (layout ?? theme.layouts[0]!).id;
      section.layoutOptions = layout && chosen ? clone(chosen.layoutOptions) : defaultLayoutOptions(theme.layouts[0]!);
    }
    this.changed();
  }

  /**
   * What the preview of `name` draws with: this draft, or the draft as it would be after Use this theme.
   * Null when that is what the site has already.
   */
  previewOf(name: ThemeName): { appearance: AppearanceSettings; sections: Section[]; menus: Record<MenuLocation, MenuItem[]> } | null {
    if (!this.dirty() && name === this.saved.appearance.theme) return null;
    const trial = new AppearanceStore({ ...this.saved, themeChoices: this.themeChoices });
    Object.assign(trial, { fonts: this.fonts, appearance: clone(this.appearance), sections: clone(this.sections) });
    if (trial.appearance.theme !== name) trial.switchTheme(name);
    return { appearance: trial.appearance, sections: trial.sections, menus: { header: itemsFromRows(this.menus.header), footer: itemsFromRows(this.menus.footer) } };
  }

  /** The layout fields that changed, by section. After a change of theme the server has every section in the new theme's layout, so each goes along as this screen shows it. */
  private changedSections(switched: boolean): object[] {
    return this.sections.flatMap(({ path, layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }) => {
      const before = this.saved.sections.find((section) => section.path === path);
      if (!before) return [];
      const shows = changesFrom(before, { showCovers, showExcerpts, showDates, perPage });
      if (switched) return [{ path, layout, layoutOptions, ...shows }];
      return same(before, this.sections.find((section) => section.path === path)) ? [] : [{ path, ...changesFrom(before, { layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }) }];
    });
  }

  /**
   * Saves everything that changed in one request: the server stores all of it or, when somebody else has
   * changed a part of it since, none. Resolves to whether visitors already get what was saved.
   */
  async save(): Promise<boolean> {
    // Null says that the styles or options were taken away; a field left out would keep the stored ones.
    const withStyles = (settings: AppearanceSettings) => ({ ...settings, styles: settings.styles ?? null, themeOptions: settings.themeOptions ?? null });
    const switched = this.appearance.theme !== this.saved.appearance.theme;
    const sections = this.changedSections(switched);
    const locations = (["header", "footer"] as const).filter((location) => this.menuDirty(location));
    const menus = Object.fromEntries(locations.map((location) => [location, { items: itemsFromRows(this.menus[location]), was: { items: this.saved.menus[location] ?? [] } }]));
    const result = await api.put<{ appearance: AppearanceSettings; sections: Section[]; menus: Partial<Record<MenuLocation, MenuItem[]>>; menuLinks?: MenuLinkProblem[]; homeFollowsTheme: boolean; live: boolean; job: string | null }>("/appearance", {
      ...changesFrom(withStyles(this.saved.appearance), withStyles(this.appearance)),
      ...(sections.length ? { sections } : {}),
      ...(locations.length ? { menus } : {}),
    });
    // The answer covers the menus just saved; what was said about the others stands.
    const checked = new Set(Object.values(result.menus).flatMap((items) => rowsFromItems(items).map(({ url }) => url)));
    this.saved = { ...this.saved, appearance: clone(result.appearance), sections: clone(result.sections), menus: { ...this.saved.menus, ...clone(result.menus) }, menuLinks: [...this.saved.menuLinks.filter(({ url }) => !checked.has(url)), ...(result.menuLinks ?? [])], homeFollowsTheme: result.homeFollowsTheme };
    this.appearance = clone(result.appearance);
    this.sections = clone(result.sections);
    this.job = result.job;
    this.setStage(result.live ? "live" : "updating");
    return result.live;
  }
}

/** The draft of the Appearance screen. It lives as long as the person stays on its tabs or in a theme preview. */
export const openDraft: { store: AppearanceStore | null } = { store: null };
// Given up at the end of a session, also from a theme preview: the next sign-in starts from what is stored.
router.forgetters.push(() => (openDraft.store = null));
// Going from a theme preview to another part of the admin keeps the draft, so a session that ends there asks about it.
router.keptUnsaved.push(() => openDraft.store?.dirty() ?? false);
