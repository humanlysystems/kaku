// The publish step (Publish, PublishSchedule, PublishPage, PublishFormatPhoto, PublishDatePast and
// PublishedChangeDate mockups): how the entry looks in lists and search on the left, its settings and
// Publish or Schedule on the right. Settings changes go
// into the working copy through the editor's autosave, like any edit.

import { placeholderSlug } from "../../../src/lib/paths";
import { api, ApiError } from "../api";
import { type Child, h, replace, uid } from "../dom";
import { hold } from "../holds";
import { icon } from "../icons";
import { can, session } from "../session";
import { siteDateTime, siteDayMonth } from "./format";
import { type Menus, menuPlaceField, type MenuPlace } from "./editor-page-menus";
import { counterField, searchPreview, SEO_GUIDANCE, SEO_LIMITS, slugField, slugFromTitle, tagField, tagNames, underlineField } from "./editor-publish-fields";
import { formatField, publishedDateField, type PublishedDateField, publishTimeField, type WhenField, type Zone } from "./editor-publish-when";
import { chooseTimeCard, isTooLate, scheduledCard, scheduleZone } from "./editor-schedule";
import { type Entry, type EntryFields, liveDate, type PostSection, type FrozenCopy, sectionName, siteHost } from "./editor-types";
import { busy, button, errorMessage, notice, segmented, showProblem, switchRow } from "./ui";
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
  /** Where visitors reach it, which is what the menus link to. */
  address: string;
  /** The schedule's frozen copy, for the "edited since you scheduled" note; null when not scheduled. */
  scheduledCopy: () => FrozenCopy | null;
  /** Marks the working copy changed, so autosave sends it. */
  changed: () => void;
  canPin: boolean;
  canChangeSection: boolean;
  /** The post's top-level (h2) headings, which make its contents list. */
  headingCount: number;
  /** True when the post holds photos and no text, which picks the Photo format until someone chooses. */
  photosOnly: () => boolean;
  /** The post's first photo's address: a Photo post with no cover shows it as the cover (PublishFormatPhoto mockup). */
  firstPhoto: () => string | null;
  /** Hands over what draws again the parts that follow the working copy: the two above, and the schedule card. */
  whenBodyChanges: (refresh: () => void) => void;
  sections: PostSection[];
  fromMedia: () => Promise<MediaItem | null>;
  /** `isWanted` turns false once another cover, or none, was chosen: publishing does not wait for that file. */
  upload: (isWanted: () => boolean) => Promise<MediaItem | null>;
  onClose: () => void;
  onExit: () => void;
  /** Closes the step after it published or scheduled, unless the person went back to writing meanwhile. */
  onDone: () => void;
  /**
   * Saves, then publishes now (null) or at a time; `publishedAt` gives the post another date. Throws the server's error.
   * `address` is the check of the address typed last: false when it cannot be used. `afterwards` is part of the same step.
   */
  publish: (scheduledFor: string | null, publishedAt: string | null, address: Promise<boolean>, afterwards: () => Promise<void>) => Promise<void>;
  cancelSchedule: () => Promise<void>;
  unpublish: () => void;
  reload: (address: Promise<boolean>) => Promise<void>;
}

/** The options without the steps that need the check of the address, which only the whole panel can add. */
type OpenStep = Omit<PublishOptions, "publish" | "reload">;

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
  const photo = isPhotoPost(options) ? options.firstPhoto() : null;
  if (!photo) return [h("div", { class: "ed-cover-empty" }, icon("media", 28))];
  return [h("img", { class: "ed-cover-img", src: photo, alt: "Cover: photo 1 of the post" }), h("span", { class: "ed-cover-label" }, "Photo 1 · used as the cover")];
}

/** The cover choices of one draft. An upload can outlive the Publish step it was started in, and arrive in the next one. */
interface CoverChoices {
  asked: number;
  /** The latest choice that took effect. One made before it changes nothing any more; a cancelled or failed one never counts. */
  taken: number;
  /** Shows the cover in the step that is open now. */
  show: (item: MediaItem | null) => void;
}
const coverChoices = new WeakMap<PublishDraft, CoverChoices>();

/** The cover area, and `refresh` to draw it again when the Format changes. */
function coverBlock(options: OpenStep, onChange: () => void): { element: HTMLElement; refresh: () => void } {
  const holder = h("div", { class: "ed-cover" });
  const menuId = uid("cover-menu");
  const choices = coverChoices.get(options.draft) ?? { asked: 0, taken: 0, show: () => undefined };
  coverChoices.set(options.draft, choices);
  const take = (turn: number, item: MediaItem | null) => {
    if (turn < choices.taken) return;
    choices.taken = turn;
    options.draft.cover_media_id = item?.id ?? null;
    onChange();
    choices.show(item);
  };
  const choose = async (source: PublishOptions["upload"]) => {
    menu.hidden = true;
    const turn = ++choices.asked;
    const item = await source(() => turn >= choices.taken);
    if (item?.mime.startsWith("image/")) take(turn, item);
  };
  const menu = h(
    "div",
    { class: ["ed-menu", "ed-cover-menu"], id: menuId, role: "menu", hidden: true },
    h("button", { type: "button", role: "menuitem", onclick: () => void choose(options.fromMedia) }, "Choose from Media"),
    h("button", { type: "button", role: "menuitem", onclick: () => void choose(options.upload) }, "Upload an image"),
    h("button", { type: "button", role: "menuitem", class: "ed-danger-text", onclick: () => ((menu.hidden = true), take(++choices.asked, null)) }, "Remove cover"),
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
  choices.show = draw;
  draw(null);
  const stored = options.draft.cover_media_id;
  if (stored) void api.get<{ media: MediaItem }>(`/media/${stored}`).then((data) => void (options.draft.cover_media_id === stored && draw(data.media)), () => undefined);
  return { element: holder, refresh: () => draw(shown) };
}

/** The note under the preview fields; a Photo post's says how lists and feeds use it (PublishFormatPhoto mockup). */
export function previewNote(options: Pick<PublishOptions, "entry" | "draft">): string {
  if (isPhotoPost(options)) return "A photo post shows as its cover in lists, or its first photo when it has none, with no excerpt. The excerpt, if you write one, is used in feeds and link previews.";
  return options.entry.type === "page" ? "These change only how the page appears in search results and link previews. The text itself stays as written." : "The preview title and description change search results and link previews. The excerpt also shows in lists. The text itself stays as written.";
}

/** The line under the cover on the post itself (Publish mockup, "Cover caption"), kept in fields. */
function coverCaptionField(options: OpenStep): HTMLElement {
  const id = uid("caption");
  const hintId = uid("hint");
  const input = h("input", { id, class: "inp", type: "text", value: options.draft.fields.coverCaption ?? "", maxlength: COVER_CAPTION_MAX, "aria-describedby": hintId });
  input.addEventListener("input", () => {
    options.draft.fields = { ...options.draft.fields, coverCaption: input.value };
    options.changed();
  });
  return h("div", { class: "fld" }, h("label", { for: id }, "Cover caption ", h("span", { class: "ed-light" }, "(optional)")), input, h("span", { class: "hint", id: hintId }, "Shown under the cover on the post itself."));
}

/** Where the preview fields show up (Publish and PublishPage mockups). */
const previewIntro = (options: OpenStep): string =>
  options.entry.type === "page" ? "How the page looks in search results and link previews." : "How the post looks in search results and link previews. The cover and excerpt also show on the home page and in lists.";

interface Column {
  element: HTMLElement;
  /** Shows values again that follow something edited in the other column: the section, or the Format. */
  refresh: () => void;
}

/** The parts of the preview column, named for the phone, which spreads them over its page. */
interface PreviewColumn extends Column {
  cover: HTMLElement;
  caption: HTMLElement | null;
  title: HTMLElement;
  description: HTMLElement;
  excerpt: HTMLElement;
}

function previewColumn(options: OpenStep, onChange: () => void): PreviewColumn {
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
  const caption = entry.type === "post" ? coverCaptionField(options) : null;
  const excerptField = h("div", { class: "fld" }, h("label", { for: excerptId }, "Excerpt"), excerpt);
  const note = h("p", { class: "ed-pub-note" }, previewNote(options));
  const element = h(
    "section",
    { class: "ed-pub-col" },
    h("h2", { class: "ed-pub-h2" }, "Search and share preview"),
    intro,
    cover.element,
    caption,
    title.element,
    description.element,
    excerptField,
    note,
  );
  const refresh = () => {
    intro.textContent = previewIntro(options);
    note.textContent = previewNote(options);
    cover.refresh();
  };
  return { element, refresh, cover: cover.element, caption, title: title.element, description: description.element, excerpt: excerptField };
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

function sectionAndCategory(options: OpenStep, categories: Promise<string[]>, onSection: () => void): Child[] {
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

/** The Publish step opened last, by draft: an answer to an earlier opening changes nothing. */
const latestSteps = new WeakMap<PublishDraft, object>();

/** Ends the Publish step of a draft that another text took the place of: what it still waits for changes nothing. */
export const endStep = (draft: PublishDraft): void => void latestSteps.delete(draft);

/** An address typed in the Publish step that the draft does not have yet, by draft, so closing the step does not lose it. */
const typedAddresses = new WeakMap<PublishDraft, string>();

/** Whether such an address waits: once the step is closed there is no field on the page to tell. */
export const hasTypedAddress = (draft: PublishDraft): boolean => Boolean(typedAddresses.get(draft)?.trim());

/** The posts set to Photo here rather than by the author: text that arrives later, such as an uploaded PDF, undoes it. */
const automaticPhotos = new WeakSet<PublishDraft>();

function searchSection(options: StepOptions): Column & { fields: HTMLElement; ready: () => Promise<boolean> } {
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
  const placeholder = entry.status === "draft" && !entry.published_at && draft.slug === placeholderSlug(entry.id);
  const suggested = placeholder ? slugFromTitle(draft.title) || draft.slug : draft.slug;
  const slug = slugField(
    entry.id,
    draft.slug,
    suggested,
    host,
    (value) => {
      if (value === draft.slug || !options.isLatest()) return;
      draft.slug = value;
      options.changed();
    },
    (value) => ((path = `/${value}`), drawPreview()),
    {
      text: typedAddresses.get(draft) ?? null,
      keep: (text) => {
        if (!options.isLatest()) return;
        if (text === null) typedAddresses.delete(draft);
        else typedAddresses.set(draft, text);
      },
    },
  );
  const seoTitle = counterField("Search title", { stored: draft.seo_title, fallback: titleFallback, guidance: SEO_GUIDANCE.title, max: SEO_LIMITS.title, onInput: (value) => ((draft.seo_title = value), drawPreview(), options.changed()) });
  const seoDescription = counterField("Search description", { stored: draft.seo_description, fallback: descriptionFallback, guidance: SEO_GUIDANCE.description, max: SEO_LIMITS.description, rows: 3, onInput: (value) => ((draft.seo_description = value), drawPreview(), options.changed()) });
  drawPreview();
  const fields = h("div", { class: "ed-details-body" }, slug.element, seoTitle.element, seoDescription.element, preview.element);
  return {
    element: h("details", { class: "ed-details" }, h("summary", {}, h("span", {}, "Search and sharing", h("small", {}, "Address, search result and link preview"))), fields),
    fields,
    refresh: () => (seoTitle.refresh(), seoDescription.refresh(), drawPreview()),
    ready: slug.ready,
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
  `Built from the post’s ${headings} ${headings === 1 ? "heading" : "headings"}. On unless you turn it off here. Posts with fewer than ${CONTENTS_MIN_HEADINGS} headings never show one`;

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
function pinRow(options: OpenStep): { element: HTMLElement; refresh: () => void } {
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
const liveSince = (entry: Entry, publishedAt: string): string => (entry.type === "page" ? siteDayMonth(publishedAt) : siteDateTime(publishedAt));

export function statusLine(entry: Entry, title: string): string {
  // Changes to a live post can wait for a time as well; its status stays "published" until then.
  if (entry.scheduled_for) return `${title} · scheduled for ${siteDateTime(entry.scheduled_for)}`;
  const live = liveDate(entry);
  if (live) return `${title} · live since ${liveSince(entry, live)}`;
  return `${title} · draft`;
}

/** A post's date fields, filled in once the time zone is known: Publish time before it is live, Published date after. */
interface Timing {
  when: WhenField | null;
  dated: PublishedDateField | null;
  /** Draws the buttons again, as their labels follow the Publish time choice. */
  redraw: (initialZone?: boolean) => void;
  /** Draws the schedule card again when it does not yet say that the working copy was edited after scheduling. */
  copyEdited: () => void;
  /** Says again whether the address stays, once another one was chosen. */
  addressChanged: () => void;
}

function timingFields(options: OpenStep, zone: Promise<Zone>, timing: Timing): HTMLElement | null {
  const { entry, draft } = options;
  if (entry.type !== "post" || entry.scheduled_for) return null;
  const holder = h("div", { class: "ed-time-field" });
  // Publishing moves a post whose address was changed, so nothing is said to stay then.
  const staying = () => (`/${draft.slug}` === options.address ? `${siteHost()}${options.address}` : null);
  timing.addressChanged = () => timing.dated?.addressIs(staying());
  const live = liveDate(entry);
  if (live) {
    // The published date includes a time zone and an address hint. Reserve
    // its actual wrapping height so a late /me cannot move Publish under a click.
    const pending = publishedDateField(live, { zone: session.siteTimeZone ?? "UTC", isSite: !!session.siteTimeZone }, staying()).element;
    pending.inert = true;
    pending.style.visibility = "hidden";
    holder.append(pending);
  }
  void zone.then((found) => {
    if (live) {
      timing.dated = publishedDateField(live, found, staying(), () => timing.redraw());
      replace(holder, timing.dated.element);
    } else {
      timing.when = publishTimeField(found, () => timing.redraw());
      replace(holder, timing.when.element);
    }
    // The default action is already correct. Replacing its DOM node
    // between pointerdown and click would silently discard a publish.
    timing.redraw(true);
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
      label: entry.type === "page" ? "Update live page" : "Update live post",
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

/** What the parts of the step work with. */
type StepOptions = OpenStep & {
  publish: (scheduledFor: string | null, publishedAt: string | null, afterwards: () => Promise<void>) => Promise<void>;
  reload: () => Promise<void>;
  /** Runs a step with the fields taking no input. */
  holding: (step: () => Promise<void>) => Promise<void>;
  /** Whether this is the step opened last for its draft. */
  isLatest: () => boolean;
};

/** The buttons under the settings, or a schedule card in their place. */
function actionsArea(options: StepOptions, menuPlace: MenuPlace | null, zone: Promise<Zone>, timing: Timing): HTMLElement {
  const { entry, draft } = options;
  const area = h("div", { class: "ed-pub-actions-area" });
  const error = h("div", { class: "ed-pub-error" });
  const isLive = entry.status === "published";
  const title = draft.title || "Untitled";
  let isRunning = false;
  /** The buttons are out of date, and drawn again once the step on its way is over: new ones would take a second press. */
  let isOutdated = false;
  /** A time is being chosen in the card, which drawing again would lose. */
  let isChoosing = false;
  /** A cancel is on its way, or came too late and its card says so. Drawing again would lose the answer. */
  let isCancelling = false;
  /** The card says that the working copy was edited after the scheduled one. */
  let saysEdited = false;
  const run = async (scheduledFor: string | null, publishedAt: string | null = null) => {
    if (isRunning) return;
    replace(error);
    isRunning = true;
    try {
      await options.holding(async () => {
        await options.publish(scheduledFor, publishedAt, async () => {
          if (menuPlace && scheduledFor === null) await menuPlace.apply(`/${draft.slug}`, title);
        });
      });
      options.onDone();
    } catch (failure) {
      showProblem(error, failure);
    } finally {
      isRunning = false;
      if (isOutdated) void drawDefault();
    }
  };
  const showChooser = async (initial: string | null) => {
    const found = await zone;
    // The step closes once that is done, with whatever was chosen in the card.
    if (isRunning) return;
    isChoosing = true;
    replace(area, chooseTimeCard({ title: isLive ? `Schedule changes to “${title}”` : `Schedule “${title}”`, zone: found, initial, onSchedule: (iso) => run(iso), onCancel: drawDefault }), error);
  };
  const cancelSchedule = async () => {
    isCancelling = true;
    try {
      await options.cancelSchedule();
    } catch (failure) {
      if (!isTooLate(failure)) {
        isCancelling = false;
        // For an edit made during the cancel.
        timing.copyEdited();
      }
      throw failure;
    }
  };
  async function drawDefault(): Promise<void> {
    isOutdated = false;
    isChoosing = false;
    if (entry.scheduled_for) {
      const scheduledFor = entry.scheduled_for;
      const [live, found] = [liveDate(entry), await zone];
      const copy = options.scheduledCopy();
      saysEdited = Boolean(copy?.editedSince);
      replace(
        area,
        scheduledCard({
          title,
          scheduledFor,
          zone: found,
          sectionName: entry.type === "post" ? sectionName(copy ? copy.section : draft.section, options.sections) : "",
          liveSince: live ? siteDateTime(live) : null,
          editedSince: copy?.editedSince ? { savedAt: copy.savedAt ? siteDateTime(copy.savedAt) : null, noun: entry.type === "page" ? "page" : "post" } : null,
          onAgain: () => run(scheduledFor),
          onChangeTime: () => void showChooser(scheduledFor),
          onPublishNow: () => run(null),
          onCancelSchedule: cancelSchedule,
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
        h("button", { type: "button", class: "ed-link-button", onclick: options.onClose }, "Keep editing"),
      ),
    );
  }
  timing.redraw = (initialZone) => {
    if (isRunning) isOutdated = true;
    else if (!initialZone) void drawDefault();
  };
  timing.copyEdited = () => {
    if (entry.scheduled_for && !isChoosing && !isCancelling && !saysEdited && options.scheduledCopy()?.editedSince) timing.redraw();
  };
  void drawDefault();
  return area;
}

/** The parts of the settings column, named for the phone, where the time goes before the cover and the search fields fold away. */
interface SettingsColumn extends Column {
  head: HTMLElement;
  time: HTMLElement | null;
  search: HTMLDetailsElement;
  searchFields: HTMLElement;
  actions: HTMLElement;
  refreshForCopy: () => void;
  ready: () => Promise<boolean>;
}

function settingsColumn(options: StepOptions, menus: Menus | null, onSection: () => void): SettingsColumn {
  const { entry, draft } = options;
  const isPost = entry.type === "post";
  const isLive = entry.status === "published";
  const fields = (patch: Partial<EntryFields>) => {
    draft.fields = { ...draft.fields, ...patch };
    options.changed();
  };
  const categories = isPost ? api.get<{ terms: { name: string }[] }>("/terms?kind=category").then((data) => data.terms.map((term) => term.name), () => []) : Promise.resolve([]);
  const tagSuggestions = isPost ? tagNames() : Promise.resolve([]);
  const menuPlace = !isPost && menus ? menuPlaceField(menus, options.address) : null;
  const reading = isPost ? readingDefaults() : Promise.resolve(null);
  const zone = scheduleZone();
  const status = h("span", { class: "ed-pub-status" }, statusLine(entry, draft.title || "Untitled"));
  // The zone may have changed since the page was loaded, and the fields below use the one just read.
  void zone.then(() => (status.textContent = statusLine(entry, draft.title || "Untitled")));
  const timing: Timing = { when: null, dated: null, redraw: () => undefined, copyEdited: () => undefined, addressChanged: () => undefined };
  const search = searchSection({ ...options, changed: () => (timing.addressChanged(), options.changed()) });
  const dateFields = timingFields(options, zone, timing);
  const format = h("div", {});
  // The cover and the note under the preview follow the Format, so the preview draws again.
  const drawFormat = () => {
    const photosOnly = options.photosOnly();
    if (!photosOnly && automaticPhotos.delete(draft)) {
      const { format: _photo, ...others } = draft.fields;
      draft.fields = others;
      options.changed();
    }
    const isAutomatic = photosOnly && draft.fields.format === undefined;
    replace(format, formatField(() => draft.fields, photosOnly, (chosen) => (automaticPhotos.delete(draft), fields({ format: chosen }), onSection())));
    if (isAutomatic) automaticPhotos.add(draft);
  };
  if (isPost) drawFormat();
  const pin = isPost && options.canPin ? pinRow(options) : null;
  const onSectionChange = () => {
    pin?.refresh();
    onSection();
  };
  const review = isLive && !entry.scheduled_for;
  const heading = entry.scheduled_for ? "Manage schedule" : review ? "Review changes" : isPost ? "Publish" : "Publish page";
  const head = h("div", { class: "ed-pub-head" },
    h("h1", { class: "ed-pub-h1" }, heading), status,
    review ? h("p", { class: "ed-pub-status" }, `Your edits stay private until you update the live ${entry.type}.`) : null,
  );
  const actions = actionsArea(options, menuPlace, zone, timing);
  const element = h(
    "section",
    { class: ["ed-pub-col", "ed-pub-settings"] },
    head,
    entry.scheduled_for ? actions : dateFields,
    isPost ? sectionAndCategory(options, categories, onSectionChange) : null,
    isPost ? format : null,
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
    entry.scheduled_for ? null : actions,
    isPost ? null : h("p", { class: "ed-pub-note" }, "Pages have no section, category, tags or date, and are not scheduled."),
  );
  const refreshForCopy = () => {
    if (isPost && (draft.fields.format === undefined ? options.photosOnly() : automaticPhotos.has(draft) && !options.photosOnly())) drawFormat();
    onSection();
    timing.copyEdited();
  };
  return { element, refresh: search.refresh, ready: search.ready, refreshForCopy, head, time: dateFields, search: search.element as HTMLDetailsElement, searchFields: search.fields, actions };
}

/** Matches the Publish step's phone breakpoint in editor.css. */
const PHONE = "(max-width: 760px)";
/** One query for the whole module; each step that opens swaps in its own arrangement, so none is left behind. */
const phone = typeof matchMedia === "function" ? matchMedia(PHONE) : null;
let arrangeShown: (() => void) | null = null;
phone?.addEventListener("change", () => arrangeShown?.());

/**
 * Lays the step out: two columns, or on a phone one page with the time first and the search fields folded at its end
 * (gallery-trash-publish mockup). The fields themselves move, so what was typed stays and Tab follows what is on screen.
 */
function arrangeStep(columns: HTMLElement, preview: PreviewColumn, settings: SettingsColumn, entry: Entry): () => void {
  const [previewOrder, settingsOrder, searchOrder] = [preview.element, settings.element, settings.searchFields].map((part) => [...part.children]) as [Element[], Element[], Element[]];
  const placed: (Element | null)[] = [settings.head, settings.time, settings.search, settings.actions];
  const others = settingsOrder.filter((part) => !placed.includes(part));
  return () => {
    const isPhone = phone?.matches ?? false;
    const focused = document.activeElement;
    settings.search.open = !isPhone && entry.type === "post";
    if (isPhone) {
      replace(settings.searchFields, preview.title, preview.description, searchOrder);
      // A schedule says when, so it takes the place of the time; the buttons stay at the bottom of the screen.
      const [inPage, atBottom] = entry.scheduled_for ? [settings.actions, null] : [settings.time, settings.actions];
      replace(columns, h("div", { class: "ed-pub-one" }, settings.head, inPage, preview.cover, preview.caption, preview.excerpt, others, settings.search), atBottom);
    } else {
      replace(settings.searchFields, searchOrder);
      replace(preview.element, previewOrder);
      replace(settings.element, settingsOrder);
      replace(columns, preview.element, settings.element);
    }
    if (focused instanceof HTMLElement && focused !== document.activeElement && columns.contains(focused)) focused.focus();
  };
}

/** The whole publish step. Pages load their menus first, to show where they sit. */
export function publishPanel(given: PublishOptions): HTMLElement {
  const columns = h("div", { class: "ed-pub-cols" });
  let parts: HTMLElement[] = [];
  const isActions = (part: Element) => part.classList.contains("ed-pub-actions-area");
  // Keep the way back to editing available while a change is sent. A card with a date and a time is a form of its own.
  const fields = () => parts.flatMap((part) => (isActions(part) ? [...part.querySelectorAll<HTMLElement>(".ed-sched-card, .ed-pub-second")] : [part]));
  const holding = async (step: () => Promise<void>) => {
    const free = hold(fields());
    try {
      await step();
    } finally {
      free();
    }
  };
  const step = {};
  latestSteps.set(given.draft, step);
  let addressReady = () => Promise.resolve(true);
  const options: StepOptions = {
    ...given,
    holding,
    isLatest: () => latestSteps.get(given.draft) === step,
    // An address typed just before the button was pressed is still being checked.
    publish: (scheduledFor, publishedAt, afterwards) => given.publish(scheduledFor, publishedAt, addressReady(), afterwards),
    reload: () => holding(() => given.reload(addressReady())),
  };
  const panel = h(
    "div",
    { class: "ed-pub" },
    h("div", { class: "ed-pub-nav" },
      h("button", { type: "button", class: "ed-pub-close", onclick: options.onClose }, icon("back", 16), "Back to editing"),
      h("button", { type: "button", class: "ed-pub-close", onclick: async () => {
        const valid = await addressReady();
        if (!options.isLatest() || !panel.isConnected) return;
        if (valid) return options.onExit();
        const address = panel.querySelector<HTMLInputElement>(".ed-slug-input");
        const details = address?.closest("details");
        if (details) details.open = true;
        address?.focus();
      } }, "Close editor", icon("close", 16)),
    ),
    columns,
  );
  const draw = (menus: Menus | null) => {
    if (!options.isLatest()) return;
    // The search fields follow the preview fields, and the preview's introduction names the section.
    const preview = previewColumn(options, () => (settings.refresh(), options.changed()));
    const settings = settingsColumn(options, menus, () => preview.refresh());
    addressReady = settings.ready;
    given.whenBodyChanges(settings.refreshForCopy);
    parts = [preview, settings].flatMap((column) => [...column.element.children] as HTMLElement[]);
    arrangeShown = arrangeStep(columns, preview, settings, options.entry);
    arrangeShown();
  };
  if (options.entry.type === "page") {
    void api.get<{ menus: Menus }>("/appearance").then(
      (data) => draw(data.menus),
      () => draw(null),
    );
  } else draw(null);
  return panel;
}
