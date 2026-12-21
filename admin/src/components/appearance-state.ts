// What the Appearance tabs edit, kept in one draft so a person can move between Themes, Style, Menus
// and Layouts and save everything with one Save changes. The last saved copy sits beside the draft:
// comparing the two tells which of the three endpoints a save needs to call.

import { api } from "../api";
import { type MenuItem, type MenuRow, itemsFromRows, rowsFromItems } from "./appearance-menu-model";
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
  private listeners = new Set<() => void>();

  constructor(data: AppearanceResponse) {
    this.saved = clone(data);
    this.appearance = clone(data.appearance);
    this.sections = clone(data.sections);
    this.menus = { header: rowsFromItems(data.menus.header ?? []), footer: rowsFromItems(data.menus.footer ?? []) };
  }

  static async load(): Promise<AppearanceStore> {
    return new AppearanceStore(await api.get<AppearanceResponse>("/appearance"));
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
    if (!theme.fonts.heading.includes(settings.headingFont)) settings.headingFont = theme.fonts.heading[0]!;
    if (!theme.fonts.body.includes(settings.bodyFont)) settings.bodyFont = theme.fonts.body[0]!;
    for (const section of this.sections) {
      if (theme.layouts.some((item) => item.id === section.layout)) continue;
      const kind = anyLayout(section.layout)?.kind;
      const next = theme.layouts.find((item) => item.kind === kind) ?? theme.layouts[0]!;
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
    const lines = [`Theme: ${themeByName(before.theme).label} to ${this.theme.label}`];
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

  /** Saves each part that changed. A part that saves stays saved even if a later part fails. */
  async save(): Promise<void> {
    if (this.sectionsDirty()) {
      const payload = this.sections.map(({ path, layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }) => ({ path, layout, layoutOptions, showCovers, showExcerpts, showDates, perPage }));
      const result = await api.put<{ sections: Section[] }>("/appearance/layouts", { sections: payload });
      this.saved.sections = clone(result.sections);
      this.sections = clone(result.sections);
    }
    if (this.appearanceDirty()) {
      const result = await api.put<{ appearance: AppearanceSettings }>("/appearance", this.appearance);
      this.saved.appearance = clone(result.appearance);
      this.appearance = clone(result.appearance);
    }
    for (const location of ["header", "footer"] as const) {
      if (!this.menuDirty(location)) continue;
      const result = await api.put<{ items: MenuItem[] }>(`/menus/${location}`, { items: itemsFromRows(this.menus[location]) });
      this.saved.menus[location] = clone(result.items);
    }
    this.changed();
  }
}
