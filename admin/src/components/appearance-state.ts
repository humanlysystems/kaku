// What the Appearance tabs edit, kept in one draft so a person can move between Themes, Style, Menus
// and Layouts and save everything with one Save changes. The last saved copy sits beside the draft:
// comparing the two tells which of the three endpoints a save needs to call.

import { themeChoicesKey } from "../../../src/theme-upload/keys";
import { api } from "../api";
import { workChanged } from "../idle";
import { router } from "../router";
import { type MenuItem, type MenuRow, itemsFromRows, rowsFromItems } from "./appearance-menu-model";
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
interface ThemeChoices extends Pick<AppearanceSettings, "mode" | "accent" | "headingFont" | "bodyFont"> {
  layouts: Record<string, Pick<Section, "layout" | "layoutOptions">>;
}

export type MenuLocation = "header" | "footer";

export interface AppearanceResponse {
  appearance: AppearanceSettings;
  sections: Section[];
  menus: Record<MenuLocation, MenuItem[]>;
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
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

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

  /** The family names of the uploaded fonts, which both font menus list after the theme's own. */
  uploadedFamilies = (): string[] => this.fonts.map((font) => font.family);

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
    const { mode, accent, headingFont, bodyFont } = settings;
    const layouts = Object.fromEntries(this.sections.map((section) => [section.path, { layout: section.layout, layoutOptions: clone(section.layoutOptions) }]));
    this.themeChoices[themeChoicesKey(settings.theme)] = { mode, accent, headingFont, bodyFont, layouts };

    const theme = themeByName(name);
    const kept = this.themeChoices[themeChoicesKey(name)];
    // A new version of an uploaded theme may no longer offer a kept choice, and a font may have been removed.
    const font = (list: readonly string[], value: string | undefined) => (value !== undefined && (list.includes(value) || this.uploadedFamilies().includes(value)) ? value : list[0]!);
    settings.theme = name;
    settings.mode = kept && theme.modes.includes(kept.mode) ? kept.mode : theme.defaultMode;
    settings.accent = theme.accents.find((item) => item.value.toLowerCase() === kept?.accent.toLowerCase())?.value ?? theme.accents[0]!.value;
    settings.headingFont = font(theme.fonts.heading, kept?.headingFont);
    settings.bodyFont = font(theme.fonts.body, kept?.bodyFont);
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
   * Null while nothing is changed: the preview then shows what is saved.
   */
  previewOf(name: ThemeName): { appearance: AppearanceSettings; sections: Section[]; menus: Record<MenuLocation, MenuItem[]> } | null {
    if (!this.dirty()) return null;
    const trial = new AppearanceStore({ ...this.saved, themeChoices: this.themeChoices });
    Object.assign(trial, { fonts: this.fonts, appearance: clone(this.appearance), sections: clone(this.sections) });
    if (trial.appearance.theme !== name) trial.switchTheme(name);
    return { appearance: trial.appearance, sections: trial.sections, menus: { header: itemsFromRows(this.menus.header), footer: itemsFromRows(this.menus.footer) } };
  }

  /**
   * Saves each part that changed. A part that saves stays saved even if a later part fails. The theme
   * goes first: the server fits every layout to the stored theme, so a layout only the new theme has
   * would not survive being saved before it. Resolves to whether visitors already get the theme that was saved.
   */
  async save(): Promise<boolean> {
    let isLive = true;
    if (this.appearanceDirty()) {
      const switched = this.appearance.theme !== this.saved.appearance.theme;
      const result = await api.put<{ appearance: AppearanceSettings; sections: Section[]; homeFollowsTheme: boolean; live: boolean }>("/appearance", changesFrom(this.saved.appearance, this.appearance));
      isLive = result.live;
      this.saved.appearance = clone(result.appearance);
      this.appearance = clone(result.appearance);
      this.saved.homeFollowsTheme = result.homeFollowsTheme;
      // The new theme set every section's layout, so that is what a layout saved next replaces. The other
      // fields stay as this screen read them: the server refuses to replace another person's change to one.
      if (switched)
        this.saved.sections = this.saved.sections.map((section) => {
          const stored = result.sections.find((item) => item.path === section.path);
          return stored ? { ...section, layout: stored.layout, layoutOptions: clone(stored.layoutOptions) } : section;
        });
    }
    if (this.sectionsDirty()) {
      const payload = this.sections.flatMap(({ path, layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }) => {
        const before = this.saved.sections.find((section) => section.path === path);
        return before && !same(before, this.sections.find((section) => section.path === path)) ? [{ path, ...changesFrom(before, { layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }) }] : [];
      });
      const result = await api.put<{ sections: Section[] }>("/appearance/layouts", { sections: payload });
      this.saved.sections = clone(result.sections);
      this.sections = clone(result.sections);
    }
    for (const location of ["header", "footer"] as const) {
      if (!this.menuDirty(location)) continue;
      const result = await api.put<{ items: MenuItem[] }>(`/menus/${location}`, { items: itemsFromRows(this.menus[location]), was: { items: this.saved.menus[location] ?? [] } });
      this.saved.menus[location] = clone(result.items);
    }
    this.tellListeners();
    return isLive;
  }
}

/** The draft of the Appearance screen. It lives as long as the person stays on its tabs or in a theme preview. */
export const openDraft: { store: AppearanceStore | null } = { store: null };
// Given up at the end of a session, also from a theme preview: the next sign-in starts from what is stored.
router.forgetters.push(() => (openDraft.store = null));
// Going from a theme preview to another part of the admin keeps the draft, so a session that ends there asks about it.
router.keptUnsaved.push(() => openDraft.store?.dirty() ?? false);
