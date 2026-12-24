// Settings › Reading (SettingsReading, SettingsReadingFeeds and SettingsReadingRedirects mockups):
// the home page's blocks, the site's sections, lists, feeds, redirects and comments.

import { NOTE_LIMITS } from "../../../src/config";
import { api, query } from "../api";
import { type Child, h, uid } from "../dom";
import { href } from "../router";
import { formDialog } from "./settings-dialog";
import { actionRow, addButton, group, rowButton, selectRow, switchRow, twoColumns, valueRow } from "./settings-rows";
import { saveSettings } from "./settings-save";
import { feedsGroup } from "./settings-feeds";
import { redirectsGroup } from "./settings-redirects";
import { checkGroup, sharingPanel } from "./settings-sharing";
import type { HomeBlock, Section, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, selectField, showFieldError, textField, toast } from "./ui";

type Reading = SettingsGroups["reading"];

interface PageEntry {
  id: string;
  title: string;
}

const POSTS_PER_PAGE = [6, 9, 10, 12, 24];
const MAX_LATEST_COUNT = 20;
const DEFAULT_LATEST_COUNT = 5;
/** The admin's largest list page, enough for every page a site has. */
const PAGE_LIST_SIZE = 100;
/** A new section starts with a plain layout; Appearance › Layouts changes it. */
const STARTING_LAYOUT: Record<Section["type"], string> = { post: "year-list", project: "grid" };
/** The server's limits for a section (src/api/settings.ts, section). */
const SECTION_NAME_MAX = 60;
const SECTION_DESCRIPTION_MAX = 300;

/** What site search can cover, in the order the server stores them. */
const SEARCH_COVERS: { value: SettingsGroups["reading"]["search"]["covers"][number]; label: string }[] = [
  { value: "post", label: "Posts" },
  { value: "page", label: "Pages" },
  { value: "project", label: "Projects" },
];

const CLOSE_AFTER = [
  { value: "0", label: "Never" },
  { value: "30", label: "After 30 days" },
  { value: "90", label: "After 90 days" },
  { value: "365", label: "After a year" },
];
const NEST_DEPTH = [
  { value: "0", label: "Off" },
  { value: "2", label: "2 levels" },
  { value: "3", label: "3 levels" },
  { value: "4", label: "4 levels" },
  { value: "5", label: "5 levels" },
];
const BLOCK_KINDS = [
  { value: "intro", label: "Intro" },
  { value: "latest", label: "Latest posts" },
  { value: "projects", label: "Projects" },
  { value: "notes", label: "Notes" },
  { value: "page", label: "Page" },
];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

interface ReadingState {
  home: HomeBlock[];
  sections: Section[];
  intro: string;
  pages: PageEntry[];
  counts: Map<string, number>;
}

/** Where projects show: "projects live in Work", or a general line when no one section can be named. */
function projectsLine(sections: Section[]): string {
  const [first, ...more] = sections.filter((section) => section.type === "project");
  return first && !more.length ? `projects live in ${first.name}` : "projects live in their own section";
}

const sectionName = (state: ReadingState, path: string) => state.sections.find((section) => section.path === path)?.name ?? path;

/** The name and the line under it for each kind of block. */
function blockText(state: ReadingState, block: HomeBlock): { name: string; detail: string } {
  if (block.kind === "intro") return { name: "Intro", detail: "A short paragraph under the site title" };
  if (block.kind === "latest") return { name: `Latest from ${sectionName(state, block.section)}`, detail: plural(block.count, "post", "posts") };
  if (block.kind === "projects") return { name: `Projects from ${sectionName(state, block.section)}`, detail: "Active projects" };
  if (block.kind === "notes") return { name: "Notes", detail: `${plural(block.count, "note", "notes")}, a pinned note first` };
  return { name: `Page: ${state.pages.find((page) => page.id === block.entryId)?.title || "Untitled"}`, detail: "The whole page, as written" };
}

const sectionChoices = (state: ReadingState, type: Section["type"]) => state.sections.filter((section) => section.type === type).map((section) => ({ value: section.path, label: section.name }));
const pageChoices = (state: ReadingState) => state.pages.map((page) => ({ value: page.id, label: page.title || "Untitled" }));

/** The fields a block of one kind needs, and how to read the block back from them. */
function blockFields(state: ReadingState, kind: HomeBlock["kind"], block: HomeBlock | null): { elements: HTMLElement[]; read: () => HomeBlock | string; intro?: () => string } {
  if (kind === "intro") {
    const intro = textField("Intro", state.intro, { rows: 4, max: 2000, hint: "A short paragraph under the site title" });
    return { elements: [intro.element], read: () => ({ kind: "intro" }), intro: () => intro.input.value.trim() };
  }
  if (kind === "page") {
    const page = selectField("Page", block?.kind === "page" ? block.entryId : "", pageChoices(state));
    return { elements: [page.element], read: () => (page.select.value ? { kind: "page", entryId: page.select.value } : "Choose a page. Pages are written under Pages.") };
  }
  if (kind === "notes") return notesFields(block);
  const type = kind === "latest" ? "post" : "project";
  const current = block && block.kind === kind ? block.section : "";
  const section = selectField("Section", current, sectionChoices(state, type));
  if (kind === "projects") return { elements: [section.element], read: () => (section.select.value ? { kind: "projects", section: section.select.value } : "Add a section that lists projects first.") };
  const count = textField("Posts", String(block?.kind === "latest" ? block.count : DEFAULT_LATEST_COUNT), { type: "number" });
  count.input.setAttribute("min", "1");
  count.input.setAttribute("max", String(MAX_LATEST_COUNT));
  return {
    elements: [section.element, count.element],
    read: () => {
      const number = Number.parseInt(count.input.value, 10);
      if (!section.select.value) return "Add a section that lists posts first.";
      if (!(number >= 1 && number <= MAX_LATEST_COUNT)) return `Show between 1 and ${MAX_LATEST_COUNT} posts.`;
      return { kind: "latest", section: section.select.value, count: number };
    },
  };
}

/** The Notes block shows the newest notes; the server takes 1 to MAX_LATEST_COUNT (src/api/settings.ts, homeBlock). */
function notesFields(block: HomeBlock | null): { elements: HTMLElement[]; read: () => HomeBlock | string } {
  const count = textField("Notes", String(block?.kind === "notes" ? block.count : NOTE_LIMITS.homeCount), { type: "number" });
  count.input.setAttribute("min", "1");
  count.input.setAttribute("max", String(MAX_LATEST_COUNT));
  return {
    elements: [count.element],
    read: () => {
      const number = Number.parseInt(count.input.value, 10);
      return number >= 1 && number <= MAX_LATEST_COUNT ? { kind: "notes", count: number } : `Show between 1 and ${MAX_LATEST_COUNT} notes.`;
    },
  };
}

/** Opens the block dialog: editing keeps the kind, adding starts with a kind menu. */
async function blockDialog(state: ReadingState, existing: HomeBlock | null): Promise<HomeBlock | null> {
  const holder = h("div", { class: "set-dialog-fields" });
  let fields = blockFields(state, existing?.kind ?? "latest", existing);
  holder.replaceChildren(...fields.elements);
  const kind = selectField("Block", existing?.kind ?? "latest", BLOCK_KINDS);
  kind.select.addEventListener("change", () => {
    fields = blockFields(state, kind.select.value as HomeBlock["kind"], null);
    holder.replaceChildren(...fields.elements);
  });
  let result: HomeBlock | null = null;
  const confirmed = await formDialog(existing ? `Edit ${blockText(state, existing).name}` : "Add a block", [existing ? null : kind.element, holder], existing ? "Done" : "Add block", () => {
    const read = fields.read();
    if (typeof read === "string") return read;
    result = read;
    return null;
  });
  if (!confirmed) return null;
  if (fields.intro) state.intro = fields.intro();
  return result;
}

async function sectionDialog(state: ReadingState): Promise<Section | null> {
  const name = textField("Name", "", { max: 60, placeholder: "Notes" });
  const path = textField("Address", "", { max: 120, placeholder: "/notes", hint: "The list page’s address on the site" });
  const type = selectField("Lists", "post", [
    { value: "post", label: "Posts" },
    { value: "project", label: "Projects" },
  ]);
  const confirmed = await formDialog("Add a section", [name.element, path.element, type.element], "Add section", () => {
    if (!name.input.value.trim()) return "Give the section a name.";
    if (!path.input.value.trim().startsWith("/")) return "The address starts with /, such as /notes.";
    if (state.sections.some((section) => section.path === path.input.value.trim())) return "Another section already uses that address.";
    return null;
  });
  if (!confirmed) return null;
  const sectionType = type.select.value as Section["type"];
  return { path: path.input.value.trim(), name: name.input.value.trim(), type: sectionType, layout: STARTING_LAYOUT[sectionType], layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true };
}

/** A dialog field as the Edit section mockup draws it: label, control, and a hint under it. */
function dialogField(label: Child, control: HTMLInputElement | HTMLTextAreaElement, hint?: string): HTMLElement {
  control.id = uid("section-field");
  const hintId = uid("hint");
  if (hint) control.setAttribute("aria-describedby", hintId);
  return h("div", { class: "fld" }, h("label", { for: control.id }, label), control, hint ? h("span", { class: "hint", id: hintId }, hint) : null);
}

/**
 * Edits a section's name and description in place. The address stays as it was, like a WordPress
 * category's slug once posts link to it, so it shows locked.
 */
async function editSectionDialog(section: Section): Promise<boolean> {
  const name = h("input", { class: "inp", type: "text", value: section.name, maxlength: SECTION_NAME_MAX });
  const path = h("input", { class: ["inp", "set-locked"], type: "text", value: section.path, disabled: true });
  const description = h("textarea", { class: "inp", rows: 2, value: section.description ?? "", maxlength: SECTION_DESCRIPTION_MAX });
  const confirmed = await formDialog(
    "Edit section",
    [
      dialogField("Name", name),
      dialogField("Address", path, "Set when the section was added, so old links keep working."),
      dialogField(["Description ", h("span", { class: "set-light" }, "(optional)")], description, "Themes show it under the section’s title, and search results use it for the section’s page."),
    ],
    "Save",
    () => (name.value.trim() ? null : "Give the section a name."),
    "set-dialog-section",
  );
  if (!confirmed) return false;
  section.name = name.value.trim();
  section.description = description.value.trim();
  return true;
}

/** A section's row: its name over its description, then its address and count with an Edit button. */
function sectionRow(section: Section, detail: string, onEdit: () => void): HTMLElement {
  const description = section.description?.trim();
  return h(
    "div",
    { class: "set-row" },
    h("span", { class: "set-label" }, h("span", {}, section.name), h("span", { class: ["set-hint", !description && "set-hint-empty"] }, description || "No description")),
    h("span", { class: "set-inline" }, h("span", { class: ["set-value", "set-value-short"] }, detail), rowButton("Edit", onEdit, { ariaLabel: `Edit ${section.name}` })),
  );
}

/** The numbered row of one block, with Edit, move and remove buttons. */
function blockRow(state: ReadingState, index: number, actions: { edit: () => void; move: (by: number) => void; remove: () => void }): HTMLElement {
  const block = state.home[index]!;
  const { name, detail } = blockText(state, block);
  const total = state.home.length;
  const iconButton = (glyph: string, label: string, onclick: () => void, disabled = false) => h("button", { type: "button", class: "set-icon-btn", "aria-label": label, disabled, onclick }, glyph);
  return h(
    "div",
    { class: "set-row" },
    h("span", { class: "set-block" }, h("span", { class: "set-block-number", "aria-hidden": "true" }, String(index + 1)), h("span", { class: "set-label" }, h("span", {}, h("span", { class: "vh" }, `Block ${index + 1} of ${total}: `), name), h("span", { class: "set-hint" }, detail))),
    h(
      "span",
      { class: "set-block-actions" },
      rowButton("Edit", actions.edit, { ariaLabel: `Edit ${name}` }),
      iconButton("↑", `Move ${name} up`, () => actions.move(-1), index === 0),
      iconButton("↓", `Move ${name} down`, () => actions.move(1), index === total - 1),
      iconButton("✕", `Remove ${name}`, actions.remove),
    ),
  );
}

export function readingTab(settings: SettingsGroups): SettingsTab {
  const initial = settings.reading;
  const state: ReadingState = { home: structuredClone(initial.home), sections: structuredClone(initial.sections), intro: settings.general.intro, pages: [], counts: new Map() };
  const onePage = initial.home.length === 1 && initial.home[0]?.kind === "page";

  const mode = selectRow("Home page shows", "Blocks build the home page from your sections and pages", onePage ? "page" : "blocks", [
    { value: "blocks", label: "Blocks, in this order" },
    { value: "page", label: "One page" },
  ]);
  const homeCard = h("div", { class: "set-card" });
  const sectionsCard = h("div", { class: "set-card" });
  const sectionsNote = h("p", { class: "set-note" });
  const addBlock = addButton("+ Add block", () => void addNewBlock());
  const addSection = addButton("+ Add section", () => void addNewSection());
  const markChanged = () => homeCard.dispatchEvent(new Event("input", { bubbles: true }));

  function onePageRow(): HTMLElement {
    const current = state.home[0]?.kind === "page" ? state.home[0].entryId : "";
    const page = selectRow("Page", "The whole page, as written", current, [{ value: "", label: "Choose a page" }, ...pageChoices(state)]);
    page.select.addEventListener("change", () => {
      state.home = page.select.value ? [{ kind: "page", entryId: page.select.value }] : [];
    });
    return page.element;
  }

  function drawHome(): void {
    const rows =
      mode.select.value === "page"
        ? [onePageRow()]
        : [
            ...state.home.map((_, index) =>
              blockRow(state, index, {
                edit: () => void editBlock(index),
                move: (by) => {
                  const [moved] = state.home.splice(index, 1);
                  state.home.splice(index + by, 0, moved!);
                  markChanged();
                  drawHome();
                },
                remove: () => {
                  state.home.splice(index, 1);
                  markChanged();
                  drawHome();
                },
              }),
            ),
            actionRow(addBlock),
          ];
    homeCard.replaceChildren(mode.element, ...rows);
  }

  async function editBlock(index: number): Promise<void> {
    const edited = await blockDialog(state, state.home[index]!);
    if (!edited) return;
    state.home[index] = edited;
    markChanged();
    drawHome();
  }

  async function addNewBlock(): Promise<void> {
    const added = await blockDialog(state, null);
    if (!added) return;
    state.home.push(added);
    markChanged();
    drawHome();
  }

  function drawSections(): void {
    feeds.drawAddresses(state.sections);
    const rows = state.sections.map((section) => {
      const count = state.counts.get(section.path);
      const what = section.type === "post" ? ["post", "posts"] : ["project", "projects"];
      return sectionRow(section, count === undefined ? section.path : `${section.path} · ${plural(count, what[0]!, what[1]!)}`, () => void editSection(section));
    });
    sectionsCard.replaceChildren(...rows, actionRow(addSection));
    sectionsNote.textContent = `A section is a part of the site with its own list page, such as /blog. Each post belongs to one section; ${projectsLine(state.sections)}.`;
    sharing.setSections(state.sections);
  }

  async function editSection(section: Section): Promise<void> {
    if (!(await editSectionDialog(section))) return;
    markChanged();
    drawSections();
  }

  async function addNewSection(): Promise<void> {
    const added = await sectionDialog(state);
    if (!added) return;
    state.sections.push(added);
    markChanged();
    drawSections();
  }

  mode.select.addEventListener("change", () => {
    state.home = mode.select.value === "page" ? state.home.filter((block) => block.kind === "page").slice(0, 1) : state.home;
    drawHome();
  });

  const postsPerPage = selectRow(
    "Posts per list page",
    "The default for every section. Sections can override this in Appearance › Layouts.",
    String(initial.postsPerPage),
    [...new Set([...POSTS_PER_PAGE, initial.postsPerPage])].sort((a, b) => a - b).map((count) => ({ value: String(count), label: String(count) })),
  );
  const feeds = feedsGroup(initial, state.sections);
  const readingTime = switchRow("Show reading time", "Worked out from the word count; shown on posts and in lists", initial.readingTime);
  const comments = switchRow("Allow comments on posts", "Each post can turn them off in its Publish step. Pages and projects never take comments", initial.comments.enabled);
  const closeAfter = selectRow("Close comments on older posts", "No new comments once a post is this old", String(initial.comments.closeAfterDays), CLOSE_AFTER);
  const holdFirst = selectRow("Hold first comments for approval", "Always: a person’s first comment waits for you. None: comments that pass the spam checks go straight up.", initial.comments.holdFirst, [
    { value: "always", label: "Always" },
    { value: "none", label: "None" },
  ]);
  const nestDepth = selectRow("Threaded replies", "Readers and you can reply to a comment, nested up to this many levels", String(initial.comments.nestDepth), NEST_DEPTH);
  const notify = switchRow("Email me when a comment is waiting", "Sent to each owner, at most one email an hour with everything that came in", initial.comments.notifyOwners);
  const sharing = sharingPanel(initial.sharing, state.sections);
  // Settings saved before search existed have no search group; the server reads them as on for everything.
  const searchSettings = initial.search ?? { enabled: true, covers: ["post", "page", "project"] };
  const siteSearch = switchRow("Site search", "Adds a search button to the theme’s header and a results page at /search", searchSettings.enabled);
  const searchCovers = checkGroup(
    "What search covers",
    SEARCH_COVERS.map((choice) => ({ ...choice, checked: searchSettings.covers.includes(choice.value) })),
  );

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns([
      h("section", { class: "set-group", "aria-label": "Home page" }, h("h2", { class: "set-group-title" }, "Home page"), homeCard, h("p", { class: "set-note" }, "The theme decides how each block looks. A block that lists posts or projects uses that section’s layout from Appearance › Layouts.")),
      h("section", { class: "set-group", "aria-label": "Sections" }, h("h2", { class: "set-group-title" }, "Sections"), sectionsCard, sectionsNote),
      group("Lists", [postsPerPage.element, readingTime.element, valueRow("Last updated date", "Shown on every post and page, with the author; search engines and AI answers read it too", "Always")]),
      feeds.element,
      redirectsGroup(),
      group(
        "Search",
        [siteSearch.element, searchCovers.element],
        "Search runs in the reader’s browser from a small index of published titles and text, rebuilt each time you publish. Drafts and scheduled posts are never in it. Without scripts, the search button opens the results page instead.",
      ),
      group(
        "Comments",
        [comments.element, closeAfter.element, holdFirst.element, nestDepth.element, notify.element],
        [
          "New comments wait in ",
          h("a", { class: "set-note-link", href: href("/messages?folder=comments") }, "Messages › Comments"),
          ". Turnstile, a hidden field, and a rate limit always run. The AI spam check and Akismet are in ",
          h("a", { class: "set-note-link", href: href("/integrations") }, "Integrations › Spam protection"),
          ".",
        ],
      ),
      sharing.element,
    ]),
  );

  drawHome();
  drawSections();
  void loadLookups(state).then(() => {
    drawHome();
    drawSections();
  });

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted: Partial<Reading> = {
      postsPerPage: Number(postsPerPage.select.value),
      feedContent: feeds.content.value as Reading["feedContent"],
      feedItems: Number(feeds.items.value) as Reading["feedItems"],
      readingTime: readingTime.input.checked,
      sections: state.sections,
      home: state.home,
      comments: {
        enabled: comments.input.checked,
        closeAfterDays: Number(closeAfter.select.value) as Reading["comments"]["closeAfterDays"],
        holdFirst: holdFirst.select.value as Reading["comments"]["holdFirst"],
        nestDepth: Number(nestDepth.select.value) as Reading["comments"]["nestDepth"],
        notifyOwners: notify.input.checked,
      },
      sharing: sharing.read(),
      search: { enabled: siteSearch.input.checked, covers: searchCovers.checked() as Reading["search"]["covers"] },
    };
    const fields: Record<string, HTMLElement> = { postsPerPage: postsPerPage.select, feedContent: feeds.content, feedItems: feeds.items, sections: addSection, home: addBlock, path: addSection, name: addSection, description: addSection, closeAfterDays: closeAfter.select, holdFirst: holdFirst.select, nestDepth: nestDepth.select, "sharing.buttons": sharing.errorTarget(), "search.covers": searchCovers.first ?? siteSearch.input };
    const saved = await busy(saveButton, async () => {
      try {
        await saveSettings("reading", initial, wanted);
        // The intro text belongs to General; an edited Intro block saves it there too.
        if (state.intro !== settings.general.intro) await saveSettings("general", settings.general, { intro: state.intro });
        toast("Settings saved.");
        return true;
      } catch (error) {
        if (!showFieldError(form, error, fields)) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}

/** Page titles for the blocks and how many entries each section lists. Projects carry no section, so a projects section lists them all. */
async function loadLookups(state: ReadingState): Promise<void> {
  const pages = api.get<{ entries: PageEntry[] }>(`/entries${query({ type: "page", perPage: PAGE_LIST_SIZE })}`).then((data) => (state.pages = data.entries));
  const counts = state.sections.map((section) =>
    api.get<{ total: number }>(`/entries${query({ type: section.type, section: section.type === "post" ? section.path : undefined })}`).then((data) => state.counts.set(section.path, data.total)),
  );
  await Promise.allSettled([pages, ...counts]);
}
