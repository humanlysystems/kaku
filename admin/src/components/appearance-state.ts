// What the Appearance tabs edit, kept in one draft so a person can move between Themes, Style, Menus
// and Layouts and save everything with one Save changes. The last saved copy sits beside the draft:
// comparing the two tells which of the three endpoints a save needs to call.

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

export type MenuLocation = "header" | "footer";

export interface AppearanceResponse {
  appearance: AppearanceSettings;
  sections: Section[];
  menus: Record<MenuLocation, MenuItem[]>;
  /** The site-wide per-page default from Settings › Reading, when the server sends it. */
  postsPerPage?: number;
  /** The networks with a profile in Settings › General. */
  socialNetworks: SocialNetwork[];
}

const clone = <T>(value: T): T => structuredClone(value);
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** The layout a section moves to under another theme: its own when offered, else the first of its kind, else the theme's default. */
const layoutUnder = (theme: ReturnType<typeof themeByName>, layoutId: string) =>
  theme.layouts.find((item) => item.id === layoutId) ?? theme.layouts.find((item) => item.kind === anyLayout(layoutId)?.kind) ?? theme.layouts[0]!;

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
  private listeners = new Set<() => void>();

  constructor(data: AppearanceResponse) {
    this.saved = clone(data);
    this.appearance = clone(data.appearance);
    this.sections = clone(data.sections);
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
   * Picks a theme in the draft and carries the other settings across the way docs/design.md
   * ("Appearance settings") describes: each section moves to the new theme's first layout of the
   * same kind (photo or text), or its default layout; the colour mode, accent and fonts move to the
   * theme's defaults only when the old value is not one it offers. Menu placement is kept.
   */
  switchTheme(name: ThemeName): void {
    const theme = themeByName(name);
    const settings = this.appearance;
    settings.theme = name;
    if (!theme.modes.includes(settings.mode)) settings.mode = theme.defaultMode;
    if (!theme.accents.some((accent) => accent.value.toLowerCase() === settings.accent.toLowerCase())) settings.accent = theme.accents[0]!.value;
    // An uploaded font works under every theme, so it stays chosen.
    const uploaded = this.uploadedFamilies();
    if (!theme.fonts.heading.includes(settings.headingFont) && !uploaded.includes(settings.headingFont)) settings.headingFont = theme.fonts.heading[0]!;
    if (!theme.fonts.body.includes(settings.bodyFont) && !uploaded.includes(settings.bodyFont)) settings.bodyFont = theme.fonts.body[0]!;
    for (const section of this.sections) {
      const next = layoutUnder(theme, section.layout);
      if (next.id === section.layout) continue;
      section.layout = next.id;
      section.layoutOptions = defaultLayoutOptions(next);
    }
    this.changed();
  }

  /** The lines Kaku lists before a theme change is saved and every page is rebuilt. */
  themeChanges(): string[] {
    const before = this.saved.appearance;
    const after = this.appearance;
    if (before.theme === after.theme) return [];
    const modeLabel = (mode: ColourMode) => singleModeLabel(this.theme) ?? MODE_LABEL[mode];
    const lines = [`Theme: ${themeByName(before.theme).label} to ${this.theme.label}`, `Home page: ${this.theme.homePage}, as ${this.theme.label} sets it out`];
    if (before.mode !== after.mode) lines.push(`Colour: ${MODE_LABEL[before.mode]} to ${modeLabel(after.mode)}`);
    if (before.accent.toLowerCase() !== after.accent.toLowerCase()) lines.push(`Accent colour: ${this.theme.accents.find((accent) => accent.value.toLowerCase() === after.accent.toLowerCase())?.label ?? after.accent}`);
    if (before.headingFont !== after.headingFont) lines.push(`Headings: ${before.headingFont} to ${after.headingFont}`);
    if (before.bodyFont !== after.bodyFont) lines.push(`Body text: ${before.bodyFont} to ${after.bodyFont}`);
    for (const section of this.sections) {
      const old = this.saved.sections.find((item) => item.path === section.path);
      if (old && old.layout !== section.layout) lines.push(`${section.name}: ${anyLayout(old.layout)?.label ?? old.layout} to ${anyLayout(section.layout)?.label ?? section.layout}`);
    }
    return lines;
  }

  /**
   * Saves each part that changed. A part that saves stays saved even if a later part fails. The theme
   * goes first: the server fits every layout to the stored theme, so a layout only the new theme has
   * would not survive being saved before it.
   */
  async save(): Promise<void> {
    if (this.appearanceDirty()) {
      const switched = this.appearance.theme !== this.saved.appearance.theme;
      const result = await api.put<{ appearance: AppearanceSettings; sections: Section[] }>("/appearance", changesFrom(this.saved.appearance, this.appearance));
      this.saved.appearance = clone(result.appearance);
      this.appearance = clone(result.appearance);
      // A new theme moves the stored layouts and drops options it does not have, so what it left is what
      // a layout saved next replaces. Anything else that differs is another person's choice: it stays
      // unseen here, and the server refuses to replace it.
      if (switched)
        this.saved.sections = this.saved.sections.map((section) => {
          const stored = result.sections.find((item) => item.path === section.path);
          const moved = layoutUnder(this.theme, section.layout).id;
          const fromTheme = stored?.layout === moved && (moved !== section.layout || Object.entries(stored.layoutOptions).every(([option, value]) => same(value, section.layoutOptions[option])));
          return stored && fromTheme ? { ...section, layout: stored.layout, layoutOptions: clone(stored.layoutOptions) } : section;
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
  }
}

/** The draft of the Appearance screen. It lives as long as the person stays on its tabs or in a theme preview. */
export const openDraft: { store: AppearanceStore | null } = { store: null };
// Given up at the end of a session, also from a theme preview: the next sign-in starts from what is stored.
router.forgetters.push(() => (openDraft.store = null));
// Going from a theme preview to another part of the admin keeps the draft, so a session that ends there asks about it.
router.keptUnsaved.push(() => openDraft.store?.dirty() ?? false);
