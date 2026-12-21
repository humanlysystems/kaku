// The publish step (Publish, PublishSchedule and PublishPage mockups): how the entry looks in lists
// and search on the left, its settings and Publish or Schedule on the right. Settings changes go
// into the working copy through the editor's autosave, like any edit.

import { api } from "../api";
import { type Child, h, replace, uid } from "../dom";
import { icon } from "../icons";
import { can, session } from "../session";
import { formatDateTime } from "./format";
import { type Menus, menuPlaceField, type MenuPlace } from "./editor-page-menus";
import { counterField, searchPreview, SEO_GUIDANCE, SEO_LIMITS, slugField, slugFromTitle, tagField, underlineField } from "./editor-publish-fields";
import { chooseTimeCard, scheduledCard, scheduleZone } from "./editor-schedule";
import { type Entry, type EntryFields, type PostSection, type ScheduledCopy, sectionName, siteHost } from "./editor-types";
import { busy, button, errorMessage, notice, segmented, switchRow } from "./ui";
import { type MediaItem, srcset } from "./upload";

/** The settings the publish step edits; the editor sends them with every save. */
export interface PublishDraft {
  title: string;
  excerpt: string;
  preview_title: string;
  preview_description: string;
  seo_title: string;
  seo_description: string;
  cover_media_id: string | null;
  slug: string;
  tags: string[];
  category: string | null;
  section: string | null;
  /** Only a section the person picked is sent; an author's save leaves the section alone. */
  sectionChanged: boolean;
  pinned: boolean;
  fields: EntryFields;
}

export interface PublishOptions {
  entry: Entry;
  draft: PublishDraft;
  /** The schedule's frozen copy, for the "edited since you scheduled" note; null when not scheduled. */
  scheduledCopy: ScheduledCopy | null;
  /** Marks the working copy changed, so autosave sends it. */
  changed: () => void;
  canPin: boolean;
  canChangeSection: boolean;
  sections: PostSection[];
  fromMedia: () => Promise<MediaItem | null>;
  upload: () => Promise<MediaItem | null>;
  onClose: () => void;
  /** Saves, then publishes now (null) or at a time. Throws the server's error. */
  publish: (scheduledFor: string | null) => Promise<void>;
  cancelSchedule: () => Promise<void>;
  unpublish: () => void;
  reload: () => void;
}

const EXCERPT_MAX = 1000;
const PREVIEW_TITLE_MAX = SEO_LIMITS.title;
const PREVIEW_DESCRIPTION_MAX = SEO_LIMITS.description;
const COVER_SIZES = "(max-width: 900px) 100vw, 520px";
const NEW_CATEGORY = "\u0000new";

type CoverStyle = NonNullable<EntryFields["cover"]>;
type PageWidth = NonNullable<EntryFields["width"]>;

function coverBlock(options: PublishOptions, onChange: () => void): HTMLElement {
  const holder = h("div", { class: "ed-cover" });
  const menuId = uid("cover-menu");
  const choose = async (source: () => Promise<MediaItem | null>) => {
    menu.hidden = true;
    const item = await source();
    if (!item || !item.mime.startsWith("image/")) return;
    options.draft.cover_media_id = item.id;
    onChange();
    draw(item);
  };
  const menu = h(
    "div",
    { class: ["ed-menu", "ed-cover-menu"], id: menuId, role: "menu", hidden: true },
    h("button", { type: "button", role: "menuitem", onclick: () => void choose(options.fromMedia) }, "Choose from Media"),
    h("button", { type: "button", role: "menuitem", onclick: () => void choose(options.upload) }, "Upload an image"),
    h("button", { type: "button", role: "menuitem", class: "ed-danger-text", onclick: () => ((menu.hidden = true), (options.draft.cover_media_id = null), onChange(), draw(null)) }, "Remove cover"),
  );
  const toggle = h("button", { type: "button", class: "ed-cover-button", "aria-haspopup": "menu", "aria-controls": menuId, onclick: () => (menu.hidden = !menu.hidden) });
  function draw(item: MediaItem | null): void {
    toggle.textContent = item ? "Change cover" : "Add a cover";
    replace(
      holder,
      item ? h("img", { class: "ed-cover-img", src: item.url, srcset: item.variants.length ? srcset(item) : undefined, sizes: COVER_SIZES, alt: item.alt ? `Cover: ${item.alt}` : "Cover image" }) : h("div", { class: "ed-cover-empty" }, icon("media", 28)),
      toggle,
      menu,
    );
  }
  draw(null);
  if (options.draft.cover_media_id) void api.get<{ media: MediaItem }>(`/media/${options.draft.cover_media_id}`).then((data) => draw(data.media), () => undefined);
  return holder;
}

function previewColumn(options: PublishOptions, onChange: () => void): HTMLElement {
  const { draft, entry } = options;
  const noun = entry.type === "page" ? "page" : "post";
  const title = underlineField("Preview title", draft.preview_title, { placeholder: draft.title || "Untitled", hint: `Uses the ${noun} title until you change it.`, max: PREVIEW_TITLE_MAX, big: true, onInput: (value) => ((draft.preview_title = value), onChange()) });
  const description = underlineField("Preview description", draft.preview_description, { placeholder: draft.excerpt, hint: "Uses the excerpt until you change it.", max: PREVIEW_DESCRIPTION_MAX, onInput: (value) => ((draft.preview_description = value), onChange()) });
  const excerptId = uid("excerpt");
  const excerpt = h("textarea", { id: excerptId, class: ["ed-u", "ed-u-small", "ed-u-area"], rows: 2, maxlength: EXCERPT_MAX, value: draft.excerpt });
  excerpt.addEventListener("input", () => {
    draft.excerpt = excerpt.value;
    description.input.placeholder = excerpt.value;
    onChange();
  });
  return h(
    "section",
    { class: "ed-pub-col" },
    h("h2", { class: "ed-pub-h2" }, "Search and share preview"),
    h("p", { class: "ed-pub-intro" }, entry.type === "page" ? "How the page looks in search results and link previews." : "How the post looks on the home page, in its section’s list, in search results and in link previews."),
    coverBlock(options, onChange),
    title.element,
    description.element,
    h("div", { class: "fld" }, h("label", { for: excerptId }, "Excerpt"), excerpt),
    h("p", { class: "ed-pub-note" }, `These change only how the ${noun} appears in lists, search results and link previews. The text itself stays as written.`),
  );
}

function sectionAndCategory(options: PublishOptions, categories: Promise<string[]>): Child[] {
  const { draft } = options;
  const sectionId = uid("section");
  const original = draft.section;
  const choices = options.canChangeSection ? options.sections : options.sections.filter((section) => section.path === original);
  const sectionSelect = h(
    "select",
    { id: sectionId, class: "inp", disabled: !options.canChangeSection },
    (choices.length ? choices : [{ path: original ?? "", name: sectionName(original, options.sections) }]).map((section) => h("option", { value: section.path, selected: section.path === draft.section }, section.name)),
  );
  const sectionHint = h("p", { class: "ed-pub-note" });
  const updateHint = () => {
    const from = sectionName(original, options.sections);
    const to = sectionName(draft.section, options.sections);
    sectionHint.hidden = options.sections.length < 2 || !options.canChangeSection;
    sectionHint.textContent = draft.section === original ? `Moving it to another section keeps its address; it leaves the ${from} list and joins the new one.` : `Moving it to ${to} keeps its address; it leaves the ${from} list and joins the ${to} list.`;
  };
  sectionSelect.addEventListener("change", () => {
    draft.section = sectionSelect.value;
    draft.sectionChanged = draft.section !== original;
    updateHint();
    options.changed();
  });
  updateHint();

  const categoryId = uid("category");
  const categorySelect = h("select", { id: categoryId, class: "inp" });
  const newName = h("input", { class: "inp", type: "text", placeholder: "New category name", "aria-label": "New category name", maxlength: 60, hidden: true });
  void categories.then((names) => {
    const all = draft.category && !names.includes(draft.category) ? [...names, draft.category] : names;
    replace(categorySelect, h("option", { value: "", selected: !draft.category }, "No category"), all.map((name) => h("option", { value: name, selected: name === draft.category }, name)), h("option", { value: NEW_CATEGORY }, "New category…"));
  });
  categorySelect.addEventListener("change", () => {
    newName.hidden = categorySelect.value !== NEW_CATEGORY;
    if (!newName.hidden) return newName.focus();
    draft.category = categorySelect.value || null;
    options.changed();
  });
  newName.addEventListener("input", () => {
    draft.category = newName.value.trim() || null;
    options.changed();
  });
  return [
    h("div", { class: "fld-row" }, h("div", { class: "fld" }, h("label", { for: sectionId }, "Section"), sectionSelect), h("div", { class: "fld" }, h("label", { for: categoryId }, "Category"), categorySelect, newName)),
    sectionHint,
  ];
}

function segmentedField(legend: string, value: string, choices: { value: string; label: string }[], hint: string, onPick: (value: string) => void): HTMLElement {
  const control = segmented(legend, value, choices);
  for (const input of control.inputs) input.addEventListener("change", () => onPick(control.value()));
  return h("fieldset", { class: "ed-fieldset" }, h("legend", { class: "ed-legend" }, legend), control.element, h("span", { class: "hint" }, hint));
}

function searchSection(options: PublishOptions, open: boolean): HTMLElement {
  const { draft, entry } = options;
  const host = siteHost();
  const siteTitle = session.config?.siteTitle ?? "";
  const preview = searchPreview(host);
  let path = `/${draft.slug}`;
  const titleFallback = () => [draft.preview_title || draft.title || "Untitled", siteTitle].filter(Boolean).join(" · ");
  const descriptionFallback = () => draft.preview_description || draft.excerpt;
  const refresh = () => preview.update({ path, title: draft.seo_title || titleFallback(), description: draft.seo_description || descriptionFallback() });
  // A draft keeps its placeholder address until it is published; like Ghost, the first publish step
  // offers one made from the title instead.
  const placeholder = entry.status === "draft" && !entry.published_at && /^draft-[0-9a-f]{8}$/.test(draft.slug);
  const suggested = placeholder ? slugFromTitle(draft.title) || draft.slug : draft.slug;
  const slug = slugField(
    entry.id,
    draft.slug,
    suggested,
    host,
    (value) => {
      if (value === draft.slug) return;
      draft.slug = value;
      options.changed();
    },
    (value) => ((path = `/${value}`), refresh()),
  );
  const seoTitle = counterField("Search title", draft.seo_title, { guidance: SEO_GUIDANCE.title, max: SEO_LIMITS.title, placeholder: titleFallback(), onInput: (value) => ((draft.seo_title = value), refresh(), options.changed()) });
  const seoDescription = counterField("Search description", draft.seo_description, { guidance: SEO_GUIDANCE.description, max: SEO_LIMITS.description, rows: 3, placeholder: descriptionFallback(), onInput: (value) => ((draft.seo_description = value), refresh(), options.changed()) });
  refresh();
  return h("details", { class: "ed-details", open }, h("summary", {}, "Search and sharing"), h("div", { class: "ed-details-body" }, slug, seoTitle, seoDescription, preview.element));
}

const CLOSE_AFTER_TEXT: Record<number, string> = { 30: "30 days", 90: "90 days", 365: "a year" };

/** The site's comment settings, read by owners only; everyone else sees the hint without them. */
async function commentSettingsHint(): Promise<string> {
  const base = "Starts from Settings › Reading.";
  if (!can("settings")) return base;
  try {
    const { settings } = await api.get<{ settings: { reading: { comments: { enabled: boolean; closeAfterDays: number } } } }>("/settings");
    const { enabled, closeAfterDays } = settings.reading.comments;
    if (!enabled) return `${base} Comments are off for the whole site there.`;
    const closes = CLOSE_AFTER_TEXT[closeAfterDays];
    return closes ? `${base} Comments close ${closes} after publishing` : base;
  } catch {
    return base;
  }
}

/** Comments on this post (Publish mockup); on unless the post turns them off. */
function commentsRow(current: EntryFields, onChange: (allowed: boolean) => void): HTMLElement {
  const row = switchRow("Comments", current.comments !== false, "Starts from Settings › Reading.");
  row.input.setAttribute("aria-label", "Allow comments on this post");
  row.input.addEventListener("change", () => onChange(row.input.checked));
  const hint = row.element.querySelector(".hint");
  void commentSettingsHint().then((text) => hint && (hint.textContent = text));
  return row.element;
}

function pinRow(options: PublishOptions): HTMLElement {
  const input = h("input", { type: "checkbox", class: "ed-check-input", checked: options.draft.pinned });
  input.addEventListener("change", () => {
    options.draft.pinned = input.checked;
    options.changed();
  });
  return h("label", { class: "ed-check" }, input, h("span", {}, "Pin to the home page", h("span", { class: "ed-check-hint" }, "Keeps it at the top of the home page’s latest posts.")));
}

function statusLine(entry: Entry, title: string): string {
  if (entry.status === "published" && entry.published_at) return `${title} · live since ${formatDateTime(entry.published_at)}`;
  if (entry.status === "scheduled" && entry.scheduled_for) return `${title} · scheduled for ${formatDateTime(entry.scheduled_for)}`;
  return `${title} · draft`;
}

/** The buttons under the settings, or a schedule card in their place. */
function actionsArea(options: PublishOptions, menuPlace: MenuPlace | null): HTMLElement {
  const { entry, draft } = options;
  const area = h("div", { class: "ed-pub-actions-area" });
  const error = h("div", { class: "ed-pub-error" });
  const isLive = entry.status === "published";
  const title = draft.title || "Untitled";
  const zone = scheduleZone();
  const run = async (scheduledFor: string | null) => {
    replace(error);
    try {
      await options.publish(scheduledFor);
      if (menuPlace && scheduledFor === null) await menuPlace.apply(`/${draft.slug}`, title);
      options.onClose();
    } catch (failure) {
      replace(error, notice(errorMessage(failure), "danger"));
    }
  };
  const showChooser = async (initial: string | null) => {
    replace(area, chooseTimeCard({ title: isLive ? `Schedule changes to “${title}”` : `Schedule “${title}”`, zone: await zone, initial, onSchedule: (iso) => run(iso), onCancel: drawDefault }), error);
  };
  async function drawDefault(): Promise<void> {
    if (entry.status === "scheduled" && entry.scheduled_for) {
      const scheduledFor = entry.scheduled_for;
      replace(
        area,
        scheduledCard({
          title,
          scheduledFor,
          zone: await zone,
          sectionName: entry.type === "post" ? sectionName(draft.section, options.sections) : "",
          liveSince: entry.published_at ? formatDateTime(entry.published_at) : null,
          editedSince: options.scheduledCopy?.editedSince ? { savedAt: formatDateTime(options.scheduledCopy.savedAt), noun: entry.type === "page" ? "page" : "post" } : null,
          onAgain: () => run(scheduledFor),
          onChangeTime: () => void showChooser(scheduledFor),
          onPublishNow: () => run(null),
          onCancelSchedule: options.cancelSchedule,
          onUnpublish: options.unpublish,
          onKeepPublished: options.reload,
        }),
        error,
      );
      return;
    }
    const publishLabel = isLive ? "Publish changes" : entry.type === "page" ? "Publish page" : "Publish";
    const publish = button(publishLabel, () => void busy(publish, () => run(null)), { extraClass: "ed-pub-main" });
    replace(
      area,
      error,
      h(
        "div",
        { class: "ed-pub-actions" },
        publish,
        // Pages are not scheduled (PublishPage mockup).
        entry.type === "post" ? button(isLive ? "Schedule changes" : "Schedule", () => void showChooser(null), { kind: "btn2", extraClass: "ed-pub-second" }) : null,
        h("button", { type: "button", class: "ed-link-button", onclick: options.onClose }, "Back to editing"),
      ),
    );
  }
  void drawDefault();
  return area;
}

function settingsColumn(options: PublishOptions, menus: Menus | null): HTMLElement {
  const { entry, draft } = options;
  const isPost = entry.type === "post";
  const isLive = entry.status === "published";
  const fields = (patch: Partial<EntryFields>) => {
    draft.fields = { ...draft.fields, ...patch };
    options.changed();
  };
  const categories = isPost ? api.get<{ terms: { name: string }[] }>("/terms?kind=category").then((data) => data.terms.map((term) => term.name), () => []) : Promise.resolve([]);
  const tagNames = isPost ? api.get<{ terms: { name: string }[] }>("/terms?kind=tag").then((data) => data.terms.map((term) => term.name), () => []) : Promise.resolve([]);
  const menuPlace = !isPost && menus ? menuPlaceField(menus, entry.public_path) : null;
  return h(
    "section",
    { class: ["ed-pub-col", "ed-pub-settings"] },
    h("div", { class: "ed-pub-head" }, h("h1", { class: "ed-pub-h1" }, isLive ? "Publish changes" : isPost ? "Publish" : "Publish page"), h("span", { class: "ed-pub-status" }, statusLine(entry, draft.title || "Untitled"))),
    isPost ? sectionAndCategory(options, categories) : null,
    isPost ? tagField(draft.tags, tagNames, (tags) => ((draft.tags = tags), options.changed())) : null,
    isPost
      ? segmentedField(
          "Cover on the post page",
          draft.fields.cover ?? "full",
          [
            { value: "full", label: "Full width" },
            { value: "inline", label: "Inline" },
            { value: "none", label: "None" },
          ],
          "Inline keeps the cover inside the text column. None hides it on the post page but keeps it for lists and link previews.",
          (value) => fields({ cover: value as CoverStyle }),
        )
      : null,
    isPost ? commentsRow(draft.fields, (allowed) => fields({ comments: allowed })) : null,
    menuPlace?.element,
    isPost
      ? null
      : segmentedField(
          "Page width",
          draft.fields.width ?? "standard",
          [
            { value: "standard", label: "Standard" },
            { value: "wide", label: "Wide" },
            { value: "full", label: "Full" },
          ],
          "Wide suits pages with tables or photos; Full fills the window, for a landing-style page.",
          (value) => fields({ width: value as PageWidth }),
        ),
    searchSection(options, isPost),
    isPost && options.canPin ? pinRow(options) : null,
    actionsArea(options, menuPlace),
    isPost ? null : h("p", { class: "ed-pub-note" }, "Pages have no section, category, tags or date, and are not scheduled."),
  );
}

/** The whole publish step. Pages load their menus first, to show where they sit. */
export function publishPanel(options: PublishOptions): HTMLElement {
  const columns = h("div", { class: "ed-pub-cols" });
  const panel = h(
    "div",
    { class: "ed-pub" },
    h("button", { type: "button", class: "ed-pub-close", "aria-label": "Close and keep editing", onclick: options.onClose }, icon("close", 22)),
    columns,
  );
  const draw = (menus: Menus | null) => replace(columns, previewColumn(options, options.changed), settingsColumn(options, menus));
  if (options.entry.type === "page") {
    void api.get<{ menus: Menus }>("/appearance").then(
      (data) => draw(data.menus),
      () => draw(null),
    );
  } else draw(null);
  return panel;
}
