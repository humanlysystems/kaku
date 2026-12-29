// Appearance › Layouts (AppearanceLayouts and AppearanceLayoutsIki mockups): per section, the list
// layout from those the active theme offers, the chosen layout's options, items per page and which
// details show, with a preview of the section changed last.

import { api, query } from "../api";
import { h, uid } from "../dom";
import { session } from "../session";
import { layoutPreview, layoutThumb, type PageCounts } from "./appearance-layout-drawings";
import { settingsLink } from "./appearance-parts";
import type { AppearanceStore, Section } from "./appearance-state";
import { anyLayout, defaultLayoutOptions, type LayoutDetail, type LayoutOption, type ThemeLayout } from "./appearance-themes";
import { emptyState, segmented } from "./ui";

const PER_PAGE_CHOICES = [6, 9, 12, 24];

/**
 * The three detail switches are stored as showCovers, showExcerpts and showDates for every section;
 * a projects section shows them as icons, one-line descriptions and status (docs/design.md).
 */
const DETAILS: { name: LayoutDetail; key: "showCovers" | "showExcerpts" | "showDates"; label: Record<Section["type"], string> }[] = [
  { name: "covers", key: "showCovers", label: { post: "Cover images", project: "Icons" } },
  { name: "excerpts", key: "showExcerpts", label: { post: "Excerpts", project: "One-line descriptions" } },
  { name: "dates", key: "showDates", label: { post: "Dates", project: "Status" } },
];

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "a, b and c" */
const listWords = (words: string[]): string => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

interface SectionCounts {
  total: number;
  published: number;
}

async function countEntries(section: Section): Promise<SectionCounts> {
  // Posts belong to a section by path; projects are listed by type, since a site has one projects list.
  const filter = section.type === "post" ? { type: "post", section: section.path } : { type: "project" };
  const [all, published] = await Promise.all([api.get<{ total: number }>(`/entries${query(filter)}`), api.get<{ total: number }>(`/entries${query({ ...filter, status: "published" })}`)]);
  return { total: all.total, published: published.total };
}

const countsLine = (section: Section, counts: SectionCounts | null): string => {
  if (!counts) return section.path;
  if (section.type === "project") return `${section.path} · ${plural(counts.total, "project")}`;
  return `${section.path} · ${plural(counts.total, "post")}${counts.published === counts.total ? "" : `, ${counts.published} published`}`;
};

function layoutChoices(store: AppearanceStore, section: Section, onChoose: () => void): HTMLElement {
  const name = uid("ap-layout");
  const legend = h("legend", { class: "vh" }, `Layout for ${section.name}`);
  const tiles = store.theme.layouts.map((item) => {
    const input = h("input", { type: "radio", name, value: item.id, class: "ap-lay-input", checked: item.id === section.layout });
    input.addEventListener("change", () => {
      section.layout = item.id;
      section.layoutOptions = defaultLayoutOptions(item);
      onChoose();
    });
    return h("label", { class: "ap-lay" }, input, layoutThumb(item.shape), h("span", { class: "ap-lay-label" }, item.label));
  });
  return h("fieldset", { class: "ap-fieldset" }, legend, h("div", { class: "ap-lay-grid" }, tiles));
}

function optionControl(section: Section, option: LayoutOption, onChange: () => void): HTMLElement {
  const labelId = uid("ap-option");
  const current = String(section.layoutOptions[option.key] ?? option.values[0]!.value);
  const control = segmented(option.label, current, option.values.map((value) => ({ value: String(value.value), label: value.label })));
  control.element.removeAttribute("aria-label");
  control.element.setAttribute("aria-labelledby", labelId);
  for (const input of control.inputs)
    input.addEventListener("change", () => {
      // Values go back with their declared type, so a column count stays a number.
      section.layoutOptions = { ...section.layoutOptions, [option.key]: option.values.find((value) => String(value.value) === control.value())!.value };
      onChange();
    });
  return h("div", { class: "ap-option" }, h("span", { class: "ap-option-label", id: labelId }, option.label), control.element);
}

function optionsBox(layout: ThemeLayout | undefined, section: Section, onChange: () => void): HTMLElement | null {
  if (!layout?.options.length) return null;
  return h("div", { class: "ap-options" }, h("span", { class: "ap-options-title" }, `${layout.label} options`), layout.options.map((option) => optionControl(section, option, onChange)));
}

function perPageSelect(section: Section, siteDefault: number | undefined, onChange: () => void): HTMLElement {
  const values = [...new Set([...PER_PAGE_CHOICES, ...(section.perPage ? [section.perPage] : [])])].sort((left, right) => left - right);
  const select = h(
    "select",
    { class: ["inp", "ap-select-small"] },
    h("option", { value: "", selected: section.perPage === null }, siteDefault ? `Site default (${siteDefault})` : "Site default"),
    values.map((value) => h("option", { value: String(value), selected: value === section.perPage }, String(value))),
  );
  select.addEventListener("change", () => {
    section.perPage = select.value ? Number(select.value) : null;
    onChange();
  });
  return h("label", { class: "ap-inline-field" }, "Per page", select);
}

function detailBox(section: Section, key: (typeof DETAILS)[number]["key"], label: string, onChange: () => void): HTMLElement {
  const input = h("input", { type: "checkbox", class: "ap-check", checked: section[key] });
  input.addEventListener("change", () => {
    section[key] = input.checked;
    onChange();
  });
  return h("label", { class: "ap-check-label" }, input, label);
}

function sectionNote(section: Section, counts: SectionCounts | null, siteDefault: number | undefined): string {
  if (section.perPage && counts && section.type === "post") {
    const pages = Math.max(1, Math.ceil(counts.published / section.perPage));
    const base = siteDefault ? `Per page overrides the site default (${siteDefault}) from Settings › Reading for this section only.` : "Per page overrides the site default from Settings › Reading for this section only.";
    return `${base} ${section.name} has ${plural(counts.published, "published post")}, so at ${section.perPage} a page its list has ${plural(pages, "page")}.`;
  }
  const layout = anyLayout(section.layout);
  // Every theme has a text layout much like the next, so only photo layouts carry the warning.
  if (layout?.kind !== "photo") return "";
  const { label } = layout;
  // Iki's and Ma's rows without a photo still count when the side alternates.
  const swapsSides = layout.id === "alternating" && section.showCovers && (section.layoutOptions.imageSide ?? "alternate") === "alternate";
  const rowsWithoutPhoto = swapsSides ? "A post without a cover image keeps a text-only row, so the photo side still alternates. " : "";
  return `${rowsWithoutPhoto}If you switch theme, ${section.name} uses that theme’s layout. ${label} is back when you return to this theme.`;
}

function sectionCard(store: AppearanceStore, section: Section, onCounts: (counts: SectionCounts) => void): HTMLElement {
  const titleId = uid("ap-sec");
  const meta = h("span", { class: "ap-row-hint" }, section.path);
  const note = h("p", { class: "ap-row-hint" });
  const options = h("div", { class: "ap-option-holder" });
  const details = h("div", { class: "ap-details" });
  let counts: SectionCounts | null = null;
  const siteDefault = store.saved.postsPerPage;

  const refresh = () => {
    meta.textContent = countsLine(section, counts);
    note.textContent = sectionNote(section, counts, siteDefault);
    note.hidden = !note.textContent;
  };
  const changed = () => {
    store.previewPath = section.path;
    refresh();
    store.changed();
  };
  // Both depend on the layout chosen: its own options, and a checkbox for each detail it can draw. A detail
  // without a checkbox keeps its saved value for a layout that draws it.
  const drawChoices = () => {
    const layout = store.theme.layouts.find((item) => item.id === section.layout);
    const box = optionsBox(layout, section, changed);
    options.replaceChildren(...(box ? [box] : []));
    const drawn = DETAILS.filter(({ name }) => !layout?.hides[section.type]?.includes(name));
    details.replaceChildren(perPage, ...drawn.map(({ key, label }) => detailBox(section, key, label[section.type], changed)));
  };

  void countEntries(section)
    .then((result) => {
      counts = result;
      refresh();
      onCounts(result);
    })
    .catch(() => undefined);
  const perPage = perPageSelect(section, siteDefault, changed);
  refresh();
  drawChoices();

  return h(
    "section",
    { class: ["panel", "ap-layout-card"], "aria-labelledby": titleId },
    h("header", { class: "ap-layout-head" }, h("h2", { class: "ap-layout-title", id: titleId }, section.name), meta),
    layoutChoices(store, section, () => {
      drawChoices();
      changed();
    }),
    options,
    details,
    note,
  );
}

/** What the preview's page line needs; only posts, whose per-page number the card explains too. */
function pageCounts(section: Section, counts: SectionCounts | undefined, siteDefault: number | undefined): PageCounts | null {
  const perPage = section.perPage ?? siteDefault;
  return section.type === "post" && counts && perPage ? { published: counts.published, perPage } : null;
}

function previewPanel(store: AppearanceStore, counts: Map<string, SectionCounts>): { element: HTMLElement; draw: () => void } {
  const title = h("h2", { class: "ap-section-title" });
  const holder = h("div");
  const host = session.config?.siteOrigin ? new URL(session.config.siteOrigin).host : "";
  const draw = () => {
    const section = store.sections.find((item) => item.path === store.previewPath) ?? store.sections[0];
    if (!section) return;
    title.textContent = `Preview · ${section.name}`;
    const shape = (store.theme.layouts.find((item) => item.id === section.layout) ?? store.theme.layouts[0]!).shape;
    holder.replaceChildren(layoutPreview(store.theme, section, shape, host, store.appearance.accent, pageCounts(section, counts.get(section.path), store.saved.postsPerPage)));
  };
  draw();
  store.onChange(draw);
  const element = h("aside", { class: "ap-aside" }, h("section", { class: ["panel", "ap-aside-card"] }, title, holder, h("p", { class: "ap-row-hint" }, "Updates as you choose. Saving rebuilds this section’s list pages and the home page block that shows it.")));
  return { element, draw };
}

export function layoutsTab(store: AppearanceStore): HTMLElement {
  const theme = store.theme;
  const offers = listWords(theme.layouts.map((item) => item.label));
  // Said only where a section starts out with options on the screen.
  const defaultHasOptions = Boolean(theme.layouts[0]?.options.length);
  const intro = h(
    "p",
    { class: "ap-intro" },
    `How each section’s list looks. Your theme, ${theme.label}, offers ${offers}; other themes offer their own layouts, and only the active theme’s appear here. `,
    defaultHasOptions ? "A layout’s own options appear under it when it is chosen. " : null,
    "Single posts, pages and projects follow the theme; a post can change its format, cover, contents list, comments and share buttons, and a page its width, in its Publish step. What the home page shows is set in ",
    settingsLink("Settings › Reading › Home page"),
    ".",
  );
  if (store.sections.length === 0) return h("div", { class: "panels" }, intro, h("div", { class: "panel" }, emptyState("No sections yet", "Sections such as a blog or a projects list are created in Settings › Reading.")));
  const counts = new Map<string, SectionCounts>();
  const preview = previewPanel(store, counts);
  const cards = store.sections.map((section) =>
    sectionCard(store, section, (result) => {
      counts.set(section.path, result);
      preview.draw();
    }),
  );
  return h("div", { class: "panels" }, intro, h("div", { class: ["ap-columns", "ap-columns-layouts"] }, h("div", { class: ["ap-main", "ap-main-wide"] }, cards), preview.element));
}
