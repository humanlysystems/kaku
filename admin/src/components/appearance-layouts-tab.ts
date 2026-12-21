// Appearance › Layouts (AppearanceLayouts and AppearanceLayoutsIki mockups): per section, the list
// layout from those the active theme offers, the chosen layout's options, items per page and which
// details show, with a preview of the section changed last.

import { api, query } from "../api";
import { h, uid } from "../dom";
import { session } from "../session";
import { layoutPreview, layoutThumb } from "./appearance-layout-drawings";
import { settingsLink } from "./appearance-parts";
import type { AppearanceStore, Section } from "./appearance-state";
import { anyLayout, defaultLayoutOptions, type LayoutOption, type ThemeLayout } from "./appearance-themes";
import { emptyState, segmented } from "./ui";

const PER_PAGE_CHOICES = [6, 9, 12, 24];

/**
 * The three detail switches are stored as showCovers, showExcerpts and showDates for every section;
 * a projects section shows them as icons, one-line descriptions and status (docs/design.md).
 */
const DETAIL_LABELS: Record<Section["type"], [string, string, string]> = {
  post: ["Cover images", "Excerpts", "Dates"],
  project: ["Icons", "One-line descriptions", "Status"],
};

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

function detailBox(section: Section, key: "showCovers" | "showExcerpts" | "showDates", label: string, onChange: () => void): HTMLElement {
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
  const label = anyLayout(section.layout)?.label ?? section.layout;
  return `If you switch to a theme without ${label}, ${section.name} moves to the closest layout it offers, and Kaku tells you before it rebuilds.`;
}

function sectionCard(store: AppearanceStore, section: Section): HTMLElement {
  const titleId = uid("ap-sec");
  const meta = h("span", { class: "ap-row-hint" }, section.path);
  const note = h("p", { class: "ap-row-hint" });
  const options = h("div");
  let counts: SectionCounts | null = null;
  const siteDefault = store.saved.postsPerPage;

  const refresh = () => {
    meta.textContent = countsLine(section, counts);
    note.textContent = sectionNote(section, counts, siteDefault);
  };
  const changed = () => {
    store.previewPath = section.path;
    refresh();
    store.changed();
  };
  const drawOptions = () => {
    const box = optionsBox(store.theme.layouts.find((item) => item.id === section.layout), section, changed);
    options.replaceChildren(...(box ? [box] : []));
  };

  void countEntries(section)
    .then((result) => {
      counts = result;
      refresh();
    })
    .catch(() => undefined);
  refresh();
  drawOptions();

  const [covers, excerpts, dates] = DETAIL_LABELS[section.type];
  return h(
    "section",
    { class: ["panel", "ap-layout-card"], "aria-labelledby": titleId },
    h("header", { class: "ap-layout-head" }, h("h2", { class: "ap-layout-title", id: titleId }, section.name), meta),
    layoutChoices(store, section, () => {
      drawOptions();
      changed();
    }),
    options,
    h("div", { class: "ap-details" }, perPageSelect(section, siteDefault, changed), detailBox(section, "showCovers", covers, changed), detailBox(section, "showExcerpts", excerpts, changed), detailBox(section, "showDates", dates, changed)),
    note,
  );
}

function previewPanel(store: AppearanceStore): HTMLElement {
  const title = h("h2", { class: "ap-section-title" });
  const holder = h("div");
  const host = session.config?.siteOrigin ? new URL(session.config.siteOrigin).host : "";
  const draw = () => {
    const section = store.sections.find((item) => item.path === store.previewPath) ?? store.sections[0];
    if (!section) return;
    title.textContent = `Preview · ${section.name}`;
    const shape = (store.theme.layouts.find((item) => item.id === section.layout) ?? store.theme.layouts[0]!).shape;
    holder.replaceChildren(layoutPreview(store.theme, section, shape, host, store.appearance.accent));
  };
  draw();
  store.onChange(draw);
  return h("aside", { class: "ap-aside" }, h("section", { class: ["panel", "ap-aside-card"] }, title, holder, h("p", { class: "ap-row-hint" }, "Updates as you choose. Saving rebuilds this section’s list pages and the home page block that shows it.")));
}

export function layoutsTab(store: AppearanceStore): HTMLElement {
  const theme = store.theme;
  const offers = listWords(theme.layouts.map((item) => item.label));
  const hasOptions = theme.layouts.some((item) => item.options.length > 0);
  const intro = h(
    "p",
    { class: "ap-intro" },
    `How each section’s list looks. Your theme, ${theme.label}, offers ${offers}; other themes offer their own layouts, and only the active theme’s appear here. `,
    hasOptions ? "A layout’s own options appear under it when it is chosen. " : null,
    "Single posts, pages and projects follow the theme; a post can change only its cover, and a page only its width, in its Publish step. What the home page shows is set in ",
    settingsLink("Settings › Reading › Home page"),
    ".",
  );
  if (store.sections.length === 0) return h("div", { class: "panels" }, intro, h("div", { class: "panel" }, emptyState("No sections yet", "Sections such as a blog or a projects list are created in Settings › Reading.")));
  return h("div", { class: "panels" }, intro, h("div", { class: "ap-columns" }, h("div", { class: ["ap-main", "ap-main-wide"] }, store.sections.map((section) => sectionCard(store, section))), previewPanel(store)));
}
