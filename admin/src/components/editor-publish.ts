// The publish step (Publish, PublishSchedule, PublishPage, PublishFormatPhoto, PublishDatePast and
// PublishedChangeDate mockups): how the entry looks in lists and search on the left, its settings and
// Publish or Schedule on the right. Settings changes go
// into the working copy through the editor's autosave, like any edit.

import { api } from "../api";
import { type Child, h, replace, uid } from "../dom";
import { icon } from "../icons";
import { can, session } from "../session";
import { formatDateTime, formatDayMonth } from "./format";
import { type Menus, menuPlaceField, type MenuPlace } from "./editor-page-menus";
import { counterField, searchPreview, SEO_GUIDANCE, SEO_LIMITS, slugField, slugFromTitle, tagField, tagNames, underlineField } from "./editor-publish-fields";
import { formatField, publishedDateField, type PublishedDateField, publishTimeField, type WhenField, type Zone } from "./editor-publish-when";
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
  /** The post's top-level (h2) headings, which make its contents list. */
  headingCount: number;
  /** True when the post holds photos and no text, which picks the Photo format until someone chooses. */
  photosOnly: boolean;
  /** The post's first photo's address: a Photo post with no cover shows it as the cover (PublishFormatPhoto mockup). */
  firstPhoto: string | null;
  sections: PostSection[];
  fromMedia: () => Promise<MediaItem | null>;
  upload: () => Promise<MediaItem | null>;
  onClose: () => void;
  /** Saves, then publishes now (null) or at a time; `publishedAt` gives the post another date. Throws the server's error. */
  publish: (scheduledFor: string | null, publishedAt?: string | null) => Promise<void>;
  cancelSchedule: () => Promise<void>;
  unpublish: () => void;
  reload: () => void;
}

const EXCERPT_MAX = 1000;
/** The server's limit (src/config.ts, ENTRY_LIMITS.coverCaptionChars). */
const COVER_CAPTION_MAX = 300;
const PREVIEW_TITLE_MAX = SEO_LIMITS.title;
const PREVIEW_DESCRIPTION_MAX = SEO_LIMITS.description;
const COVER_SIZES = "(max-width: 900px) 100vw, 520px";
const NEW_CATEGORY = "\u0000new";

type CoverStyle = NonNullable<EntryFields["cover"]>;
type PageWidth = NonNullable<EntryFields["width"]>;

const isPhotoPost = (options: Pick<PublishOptions, "entry" | "draft">): boolean => options.entry.type === "post" && options.draft.fields.format === "photo";

/** What the cover area shows with no cover chosen: a Photo post's first photo, which lists use as its cover, or the empty frame. */
export function coverStandIn(options: Pick<PublishOptions, "entry" | "draft" | "firstPhoto">): HTMLElement[] {
  if (!isPhotoPost(options) || !options.firstPhoto) return [h("div", { class: "ed-cover-empty" }, icon("media", 28))];
  return [h("img", { class: "ed-cover-img", src: options.firstPhoto, alt: "Cover: photo 1 of the post" }), h("span", { class: "ed-cover-label" }, "Photo 1 · used as the cover")];
}

/** The cover area, and `refresh` to draw it again when the Format changes. */
function coverBlock(options: PublishOptions, onChange: () => void): { element: HTMLElement; refresh: () => void } {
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
  let shown: MediaItem | null = null;
  function draw(item: MediaItem | null): void {
    shown = item;
    const standIn = item ? [] : coverStandIn(options);
    toggle.textContent = item || standIn.length > 1 ? "Change cover" : "Add a cover";
    replace(
      holder,
      item ? h("img", { class: "ed-cover-img", src: item.url, srcset: item.variants.length ? srcset(item) : undefined, sizes: COVER_SIZES, alt: item.alt ? `Cover: ${item.alt}` : "Cover image" }) : standIn,
      toggle,
      menu,
    );
  }
  draw(null);
  if (options.draft.cover_media_id) void api.get<{ media: MediaItem }>(`/media/${options.draft.cover_media_id}`).then((data) => draw(data.media), () => undefined);
  return { element: holder, refresh: () => draw(shown) };
}

/** The note under the preview fields; a Photo post's says how lists and feeds use it (PublishFormatPhoto mockup). */
export function previewNote(options: Pick<PublishOptions, "entry" | "draft">): string {
  if (isPhotoPost(options)) return "A photo post shows as its first photo in lists, with no excerpt. The excerpt, if you write one, is used in feeds and link previews.";
  const noun = options.entry.type === "page" ? "page" : "post";
  return `${options.entry.type === "post" ? "The preview title, description and excerpt change" : "These change"} only how the ${noun} appears in lists, search results and link previews. The text itself stays as written.`;
}

/** The line under the cover on the post itself (Publish mockup, "Cover caption"), kept in fields. */
function coverCaptionField(options: PublishOptions): HTMLElement {
  const id = uid("caption");
  const hintId = uid("hint");
  const input = h("input", { id, class: "inp", type: "text", value: options.draft.fields.coverCaption ?? "", maxlength: COVER_CAPTION_MAX, "aria-describedby": hintId });
  input.addEventListener("input", () => {
    options.draft.fields = { ...options.draft.fields, coverCaption: input.value };
    options.changed();
  });
  return h("div", { class: "fld" }, h("label", { for: id }, "Cover caption ", h("span", { class: "ed-light" }, "(optional)")), input, h("span", { class: "hint", id: hintId }, "Shown under the cover on the post itself."));
}

/** Where a post shows up, naming its section's list when the section is known. */
function previewIntro(options: PublishOptions): string {
  if (options.entry.type === "page") return "How the page looks in search results and link previews.";
  const section = sectionName(options.draft.section, options.sections);
  return `How the post looks on the home page, in ${section ? `the ${section}` : "its section’s"} list, in search results and in link previews.`;
}

interface Column {
  element: HTMLElement;
  /** Shows values again that follow something edited in the other column: the section, or the Format. */
  refresh: () => void;
}

function previewColumn(options: PublishOptions, onChange: () => void): Column {
  const { draft, entry } = options;
  const noun = entry.type === "page" ? "page" : "post";
  const title = underlineField("Preview title", { stored: draft.preview_title, fallback: () => draft.title || "Untitled", hint: `Uses the ${noun} title until you change it.`, max: PREVIEW_TITLE_MAX, big: true, onInput: (value) => ((draft.preview_title = value), onChange()) });
  const description = underlineField("Preview description", { stored: draft.preview_description, fallback: () => draft.excerpt, hint: "Uses the excerpt until you change it.", max: PREVIEW_DESCRIPTION_MAX, onInput: (value) => ((draft.preview_description = value), onChange()) });
  const excerptId = uid("excerpt");
  const excerpt = h("textarea", { id: excerptId, class: ["ed-u", "ed-u-small", "ed-u-area"], rows: 2, maxlength: EXCERPT_MAX, value: draft.excerpt });
  excerpt.addEventListener("input", () => {
    draft.excerpt = excerpt.value;
    description.refresh();
    onChange();
  });
  const intro = h("p", { class: "ed-pub-intro" }, previewIntro(options));
  const cover = coverBlock(options, onChange);
  const note = h("p", { class: "ed-pub-note" }, previewNote(options));
  const element = h(
    "section",
    { class: "ed-pub-col" },
    h("h2", { class: "ed-pub-h2" }, "Search and share preview"),
    intro,
    cover.element,
    entry.type === "post" ? coverCaptionField(options) : null,
    title.element,
    description.element,
    h("div", { class: "fld" }, h("label", { for: excerptId }, "Excerpt"), excerpt),
    note,
  );
  const refresh = () => {
    intro.textContent = previewIntro(options);
    note.textContent = previewNote(options);
    cover.refresh();
  };
  return { element, refresh };
}

/**
 * What moving the post to another section does. With two sections the one it can move to is named
 * before it is picked; with more, only the picked one can be.
 */
function moveHint(sections: PostSection[], from: string | null, picked: string | null): string {
  const others = sections.filter((section) => section.path !== from);
  const to = picked !== from ? picked : others.length === 1 ? others[0]!.path : null;
  const leaves = `keeps its address; it leaves the ${sectionName(from, sections)} list and joins`;
  return to ? `Moving it to ${sectionName(to, sections)} ${leaves} the ${sectionName(to, sections)} list.` : `Moving it to another section ${leaves} the new one.`;
}

function sectionAndCategory(options: PublishOptions, categories: Promise<string[]>, onSection: () => void): Child[] {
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
    sectionHint.hidden = options.sections.length < 2 || !options.canChangeSection;
    sectionHint.textContent = moveHint(options.sections, original, draft.section);
  };
  sectionSelect.addEventListener("change", () => {
    draft.section = sectionSelect.value;
    draft.sectionChanged = draft.section !== original;
    updateHint();
    onSection();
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

function searchSection(options: PublishOptions, open: boolean): Column {
  const { draft, entry } = options;
  const host = siteHost();
  const siteTitle = session.config?.siteTitle ?? "";
  const preview = searchPreview(host);
  let path = `/${draft.slug}`;
  const titleFallback = () => [draft.preview_title || draft.title || "Untitled", siteTitle].filter(Boolean).join(" · ");
  const descriptionFallback = () => draft.preview_description || draft.excerpt;
  const drawPreview = () => preview.update({ path, title: draft.seo_title || titleFallback(), description: draft.seo_description || descriptionFallback() });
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
    (value) => ((path = `/${value}`), drawPreview()),
  );
  const seoTitle = counterField("Search title", { stored: draft.seo_title, fallback: titleFallback, guidance: SEO_GUIDANCE.title, max: SEO_LIMITS.title, onInput: (value) => ((draft.seo_title = value), drawPreview(), options.changed()) });
  const seoDescription = counterField("Search description", { stored: draft.seo_description, fallback: descriptionFallback, guidance: SEO_GUIDANCE.description, max: SEO_LIMITS.description, rows: 3, onInput: (value) => ((draft.seo_description = value), drawPreview(), options.changed()) });
  drawPreview();
  return {
    element: h("details", { class: "ed-details", open }, h("summary", {}, "Search and sharing"), h("div", { class: "ed-details-body" }, slug, seoTitle.element, seoDescription.element, preview.element)),
    refresh: () => (seoTitle.refresh(), seoDescription.refresh(), drawPreview()),
  };
}

const CLOSE_AFTER_TEXT: Record<number, string> = { 30: "30 days", 90: "90 days", 365: "a year" };

const STARTS_FROM_READING = "Starts from Settings › Reading.";

interface ReadingDefaults {
  comments: { enabled: boolean; closeAfterDays: number };
  sharing: { enabled: boolean };
}

/** The site's Reading settings, read by owners only; null for everyone else or when the read fails. */
async function readingDefaults(): Promise<ReadingDefaults | null> {
  if (!can("settings")) return null;
  try {
    return (await api.get<{ settings: { reading: ReadingDefaults } }>("/settings")).settings.reading;
  } catch {
    // The hint only adds detail to "Starts from Settings › Reading", so a failed read leaves it plain.
    return null;
  }
}

function commentSettingsHint(reading: ReadingDefaults | null): string {
  if (!reading) return STARTS_FROM_READING;
  const { enabled, closeAfterDays } = reading.comments;
  if (!enabled) return `${STARTS_FROM_READING} Comments are off for the whole site there.`;
  const closes = CLOSE_AFTER_TEXT[closeAfterDays];
  return closes ? `${STARTS_FROM_READING} Comments close ${closes} after the post’s date` : STARTS_FROM_READING;
}

/** Share buttons are off unless Settings › Reading turns them on, so the hint says when they are. */
const shareSettingsHint = (reading: ReadingDefaults | null): string => (reading && !reading.sharing.enabled ? `${STARTS_FROM_READING} Share buttons are off for the whole site there.` : STARTS_FROM_READING);

/** The server's rule (src/config.ts, CONTENTS_MIN_HEADINGS): fewer headings than this never show a list. */
const CONTENTS_MIN_HEADINGS = 3;

/** PublishContents mockup. Its hint counts the headings the list is built from. */
const contentsHint = (headings: number): string =>
  `Built from the post’s ${headings} ${headings === 1 ? "heading" : "headings"}. ${STARTS_FROM_READING} Posts with fewer than ${CONTENTS_MIN_HEADINGS} headings never show one`;

/** A switch that follows a Reading setting unless the post turns it off, with the setting's state as its hint. */
function readingSwitchRow(label: string, ariaLabel: string, on: boolean, hint: Promise<string>, onChange: (on: boolean) => void): HTMLElement {
  const row = switchRow(label, on, STARTS_FROM_READING);
  row.input.setAttribute("aria-label", ariaLabel);
  row.input.addEventListener("change", () => onChange(row.input.checked));
  const hintElement = row.element.querySelector(".hint");
  void hint.then((text) => hintElement && (hintElement.textContent = text));
  return row.element;
}

/** The PublishPinned switch. More than one post can be pinned in a section; the hint names the section chosen above it. */
function pinRow(options: PublishOptions): { element: HTMLElement; refresh: () => void } {
  const hintText = () => `Shows first in the ${sectionName(options.draft.section, options.sections)} list and in the home page’s latest posts, marked Pinned`;
  const row = switchRow("Pin to the top of its section", options.draft.pinned, hintText());
  row.input.addEventListener("change", () => {
    options.draft.pinned = row.input.checked;
    options.changed();
  });
  const hint = row.element.querySelector(".hint");
  return { element: row.element, refresh: () => void (hint && (hint.textContent = hintText())) };
}

/** A post's date and time; a page shows no date on the site, so its day is enough. */
const liveSince = (entry: Entry, publishedAt: string): string => (entry.type === "page" ? formatDayMonth(publishedAt) : formatDateTime(publishedAt));

function statusLine(entry: Entry, title: string): string {
  if (entry.status === "published" && entry.published_at) return `${title} · live since ${liveSince(entry, entry.published_at)}`;
  if (entry.status === "scheduled" && entry.scheduled_for) return `${title} · scheduled for ${formatDateTime(entry.scheduled_for)}`;
  return `${title} · draft`;
}

/** A post's date fields, filled in once the time zone is known: Publish time before it is live, Published date after. */
interface Timing {
  when: WhenField | null;
  dated: PublishedDateField | null;
  /** Draws the buttons again, as their labels follow the Publish time choice. */
  redraw: () => void;
}

function timingFields(options: PublishOptions, zone: Promise<Zone>, timing: Timing): HTMLElement | null {
  const { entry, draft } = options;
  if (entry.type !== "post" || entry.status === "scheduled") return null;
  const holder = h("div");
  void zone.then((found) => {
    if (entry.status === "published" && entry.published_at) {
      timing.dated = publishedDateField(entry.published_at, found, `${siteHost()}/${draft.slug}`, () => timing.redraw());
      replace(holder, timing.dated.element);
    } else {
      timing.when = publishTimeField(found, () => timing.redraw());
      replace(holder, timing.when.element);
    }
    timing.redraw();
  });
  return holder;
}

/**
 * The main button's label and what it sends, from the Publish time or Published date fields. `send`
 * gives null while the date inputs hold no valid time, and the button waits until they do.
 */
export function mainAction(options: Pick<PublishOptions, "entry">, timing: Pick<Timing, "when" | "dated">): { label: string; send: () => { scheduledFor: string | null; publishedAt: string | null } | null } {
  const { entry } = options;
  if (entry.status === "published") {
    return {
      label: "Publish changes",
      send: () => {
        // undefined (inputs invalid) must stay distinct from null (date unchanged): turning it into
        // null would publish a cleared date as the old one.
        const changed = timing.dated ? timing.dated.changedTo() : null;
        return changed === undefined ? null : { scheduledFor: null, publishedAt: changed };
      },
    };
  }
  if (entry.type === "page") return { label: "Publish page", send: () => ({ scheduledFor: null, publishedAt: null }) };
  const choice = timing.when?.choice() ?? { kind: "now" as const };
  if (choice.kind === "now") return { label: "Publish now", send: () => ({ scheduledFor: null, publishedAt: null }) };
  if (choice.kind === "invalid") return { label: "Publish", send: () => null };
  return { label: choice.future ? "Schedule" : "Publish", send: () => (choice.future ? { scheduledFor: choice.iso, publishedAt: null } : { scheduledFor: null, publishedAt: choice.iso }) };
}

/** The buttons under the settings, or a schedule card in their place. */
function actionsArea(options: PublishOptions, menuPlace: MenuPlace | null, zone: Promise<Zone>, timing: Timing): HTMLElement {
  const { entry, draft } = options;
  const area = h("div", { class: "ed-pub-actions-area" });
  const error = h("div", { class: "ed-pub-error" });
  const isLive = entry.status === "published";
  const title = draft.title || "Untitled";
  const run = async (scheduledFor: string | null, publishedAt: string | null = null) => {
    replace(error);
    try {
      await options.publish(scheduledFor, publishedAt);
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
    const action = mainAction(options, timing);
    const choosingDate = Boolean(timing.when && timing.when.choice().kind !== "now");
    const publish = button(
      action.label,
      () => {
        const sent = action.send();
        if (sent) void busy(publish, () => run(sent.scheduledFor, sent.publishedAt));
      },
      { extraClass: "ed-pub-main" },
    );
    // The date field shows its own error under the inputs; the button waits until they are valid.
    publish.disabled = action.send() === null;
    if (choosingDate && timing.when) publish.setAttribute("aria-describedby", timing.when.hintId);
    replace(
      area,
      error,
      h(
        "div",
        { class: "ed-pub-actions" },
        publish,
        // Pages are not scheduled (PublishPage mockup); a date in Publish time schedules on its own (PublishDatePast).
        entry.type === "post" && !choosingDate ? button(isLive ? "Schedule changes" : "Schedule", () => void showChooser(null), { kind: "btn2", extraClass: "ed-pub-second" }) : null,
        h("button", { type: "button", class: "ed-link-button", onclick: options.onClose }, "Back to editing"),
      ),
    );
  }
  timing.redraw = () => void drawDefault();
  void drawDefault();
  return area;
}

function settingsColumn(options: PublishOptions, menus: Menus | null, onSection: () => void): Column {
  const { entry, draft } = options;
  const isPost = entry.type === "post";
  const isLive = entry.status === "published";
  const fields = (patch: Partial<EntryFields>) => {
    draft.fields = { ...draft.fields, ...patch };
    options.changed();
  };
  const categories = isPost ? api.get<{ terms: { name: string }[] }>("/terms?kind=category").then((data) => data.terms.map((term) => term.name), () => []) : Promise.resolve([]);
  const tagSuggestions = isPost ? tagNames() : Promise.resolve([]);
  const menuPlace = !isPost && menus ? menuPlaceField(menus, entry.public_path) : null;
  const reading = isPost ? readingDefaults() : Promise.resolve(null);
  const search = searchSection(options, isPost);
  const zone = scheduleZone();
  const timing: Timing = { when: null, dated: null, redraw: () => undefined };
  const dateFields = timingFields(options, zone, timing);
  const pin = isPost && options.canPin ? pinRow(options) : null;
  const onSectionChange = () => {
    pin?.refresh();
    onSection();
  };
  const element = h(
    "section",
    { class: ["ed-pub-col", "ed-pub-settings"] },
    h("div", { class: "ed-pub-head" }, h("h1", { class: "ed-pub-h1" }, isPost ? (isLive ? "Publish changes" : "Publish") : "Publish page"), h("span", { class: "ed-pub-status" }, statusLine(entry, draft.title || "Untitled"))),
    dateFields,
    isPost ? sectionAndCategory(options, categories, onSectionChange) : null,
    // The cover and the note under the preview follow the Format, so the preview draws again.
    isPost ? formatField(() => draft.fields, options.photosOnly, (format) => (fields({ format }), onSection())) : null,
    pin?.element,
    isPost ? tagField(draft.tags, tagSuggestions, (tags) => ((draft.tags = tags), options.changed())) : null,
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
    isPost ? readingSwitchRow("Comments", "Allow comments on this post", draft.fields.comments !== false, reading.then(commentSettingsHint), (allowed) => fields({ comments: allowed })) : null,
    isPost ? readingSwitchRow("Show a contents list", "Show a contents list on this post", draft.fields.contents !== false, Promise.resolve(contentsHint(options.headingCount)), (shown) => fields({ contents: shown })) : null,
    // No mockup draws this switch: the Sharing note in Settings › Reading says each post can turn the buttons off here, so it matches the Comments row.
    isPost ? readingSwitchRow("Share buttons", "Show share buttons on this post", draft.fields.share !== false, reading.then(shareSettingsHint), (shown) => fields({ share: shown })) : null,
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
    search.element,
    actionsArea(options, menuPlace, zone, timing),
    isPost ? null : h("p", { class: "ed-pub-note" }, "Pages have no section, category, tags or date, and are not scheduled."),
  );
  return { element, refresh: search.refresh };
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
  const draw = (menus: Menus | null) => {
    // The search fields follow the preview fields, and the preview's introduction names the section.
    const preview = previewColumn(options, () => (settings.refresh(), options.changed()));
    const settings = settingsColumn(options, menus, () => preview.refresh());
    replace(columns, preview.element, settings.element);
  };
  if (options.entry.type === "page") {
    void api.get<{ menus: Menus }>("/appearance").then(
      (data) => draw(data.menus),
      () => draw(null),
    );
  } else draw(null);
  return panel;
}
