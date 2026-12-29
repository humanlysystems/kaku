// Settings › Reading (SettingsReading, SettingsReadingFeeds and SettingsReadingRedirects mockups):
// the home page's blocks, the site's sections, lists, feeds, redirects and comments.

import { NOTE_LIMITS } from "../../../src/config";
import { homeFollowsTheme, ownThemeHome } from "../../../themes/home";
import { api, query } from "../api";
import { type Child, h, uid } from "../dom";
import { href } from "../router";
import { formDialog } from "./settings-dialog";
import { icon } from "../icons";
import { actionRow, addButton, group, rowButton, selectRow, switchRow, twoColumns, valueRow } from "./settings-rows";
import { sortableList, sortHandle } from "./sortable-list";
import { saveSettings } from "./settings-save";
import { feedsGroup } from "./settings-feeds";
import { redirectsGroup } from "./settings-redirects";
import { checkGroup, sharingPanel } from "./settings-sharing";
import type { HomeBlock, HomeShows, Section, SettingsData, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, button, selectField, showFieldError, textField, toast } from "./ui";

type Reading = SettingsGroups["reading"];

interface PageEntry {
  id: string;
  title: string;
  status: string;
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
  if (block.kind === "latest") return { name: `Latest from ${sectionName(state, block.section)}`, detail: block.count === 1 ? "The newest post, a pinned post first" : `The ${block.count} newest posts, pinned posts first` };
  if (block.kind === "projects") return { name: `Projects from ${sectionName(state, block.section)}`, detail: "Active projects" };
  if (block.kind === "notes") return { name: "Notes", detail: `${block.count === 1 ? "The newest note" : `The ${block.count} newest notes`}, a pinned note first` };
  return { name: `Page: ${state.pages.find((page) => page.id === block.entryId)?.title || "Untitled"}`, detail: "The whole page, as written" };
}

const sectionChoices = (state: ReadingState, type: Section["type"]) => state.sections.filter((section) => section.type === type).map((section) => ({ value: section.path, label: section.name }));
const pageChoices = (state: ReadingState) => state.pages.map((page) => ({ value: page.id, label: page.title || "Untitled" }));

/** What each block is chosen by: its section or page; Intro and Notes have nothing to choose. */
const blockChoice = (block: HomeBlock): string => (block.kind === "page" ? block.entryId : block.kind === "latest" || block.kind === "projects" ? block.section : "");

/**
 * The choices still open for a kind of block, as the server allows them (src/api/settings.ts,
 * homeBlocks): Intro and Notes once, Latest posts once per post section, Projects once per project
 * section, Page once per page. `editing` is the block being edited, whose own choice stays open.
 */
function openChoices(state: ReadingState, kind: HomeBlock["kind"], editing: HomeBlock | null = null): { value: string; label: string }[] {
  const taken = new Set(state.home.filter((block) => block !== editing && block.kind === kind).map(blockChoice));
  if (kind === "intro" || kind === "notes") return taken.size ? [] : [{ value: "", label: "" }];
  const all = kind === "page" ? pageChoices(state) : sectionChoices(state, kind === "latest" ? "post" : "project");
  return all.filter((choice) => !taken.has(choice.value));
}

/** The kinds of block that can still be added. */
const addableKinds = (state: ReadingState) => BLOCK_KINDS.filter((kind) => openChoices(state, kind.value as HomeBlock["kind"]).length > 0);

/** The fields a block of one kind needs, and how to read the block back from them. */
function blockFields(state: ReadingState, kind: HomeBlock["kind"], block: HomeBlock | null): { elements: HTMLElement[]; read: () => HomeBlock | string; intro?: () => string } {
  if (kind === "intro") {
    const intro = textField("Intro", state.intro, { rows: 4, max: 2000, hint: "A short paragraph under the site title." });
    return { elements: [intro.element], read: () => ({ kind: "intro" }), intro: () => intro.input.value.trim() };
  }
  if (kind === "page") {
    const page = selectField("Page", block?.kind === "page" ? block.entryId : "", openChoices(state, "page", block));
    return { elements: [page.element], read: () => (page.select.value ? { kind: "page", entryId: page.select.value } : "Choose a page. Pages are written under Pages.") };
  }
  if (kind === "notes") return countFields(block, "notes");
  const current = block && block.kind === kind ? block.section : "";
  const section = selectField("Section", current, openChoices(state, kind, block));
  if (kind === "projects") return { elements: [section.element], read: () => (section.select.value ? { kind: "projects", section: section.select.value } : "Add a section that lists projects first.") };
  const count = countFields(block, "latest");
  return {
    elements: [section.element, ...count.elements],
    read: () => {
      if (!section.select.value) return "Add a section that lists posts first.";
      const read = count.read();
      return typeof read === "string" ? read : { kind: "latest", section: section.select.value, count: read.kind === "latest" ? read.count : DEFAULT_LATEST_COUNT };
    },
  };
}

/**
 * How many of the newest posts or notes a block shows; the server takes 1 to MAX_LATEST_COUNT
 * (src/api/settings.ts, homeBlock). Lists put pinned entries first, so the hint says so.
 */
function countFields(block: HomeBlock | null, kind: "latest" | "notes"): { elements: HTMLElement[]; read: () => HomeBlock | string } {
  const what = kind === "latest" ? "posts" : "notes";
  const start = block?.kind === kind ? block.count : kind === "latest" ? DEFAULT_LATEST_COUNT : NOTE_LIMITS.homeCount;
  const hint = kind === "latest" ? `Newest first, with pinned posts at the top. 1 to ${MAX_LATEST_COUNT}; the rest stay on the section’s own page.` : `Newest first, with a pinned note at the top. 1 to ${MAX_LATEST_COUNT}.`;
  const count = textField(`How many of the newest ${what}`, String(start), { type: "number", hint });
  count.input.setAttribute("min", "1");
  count.input.setAttribute("max", String(MAX_LATEST_COUNT));
  return {
    elements: [count.element],
    read: () => {
      const number = Number.parseInt(count.input.value, 10);
      if (!(number >= 1 && number <= MAX_LATEST_COUNT)) return `Show between 1 and ${MAX_LATEST_COUNT} ${what}.`;
      return kind === "latest" ? { kind: "latest", section: "", count: number } : { kind: "notes", count: number };
    },
  };
}

/** Opens the block dialog: editing keeps the kind, adding offers only the kinds that can still be added. */
async function blockDialog(state: ReadingState, existing: HomeBlock | null): Promise<HomeBlock | null> {
  const kinds = existing ? BLOCK_KINDS : addableKinds(state);
  const firstKind = (existing?.kind ?? kinds[0]?.value ?? "latest") as HomeBlock["kind"];
  const holder = h("div", { class: "set-dialog-fields" });
  let fields = blockFields(state, firstKind, existing);
  holder.replaceChildren(...fields.elements);
  const kind = selectField("Block", firstKind, kinds);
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
    h("span", { class: "set-label" }, h("span", {}, section.name), h("span", { class: "set-hint" }, description || "No description")),
    h("span", { class: "set-inline" }, h("span", { class: ["set-value", "set-value-short"] }, detail), rowButton("Edit", onEdit, { ariaLabel: `Edit ${section.name}` })),
  );
}

/** One block's row: a drag handle, its name over what it shows, then Edit and remove. */
function blockRow(state: ReadingState, block: HomeBlock, actions: { edit: () => void; remove: () => void }): HTMLElement {
  const { name, detail } = blockText(state, block);
  return h(
    "li",
    { class: ["set-row", "sort-row"] },
    h("span", { class: "set-block" }, sortHandle(name), h("span", { class: "set-label" }, h("span", {}, name), h("span", { class: "set-hint" }, detail))),
    h("span", { class: "set-block-actions" }, rowButton("Edit", actions.edit, { ariaLabel: `Edit ${name}` }), h("button", { type: "button", class: "set-icon-btn", "aria-label": `Remove ${name}`, onclick: actions.remove }, icon("close", 14))),
  );
}

/**
 * Redraws part of the page and gives the focus back to the control that had it, or to the one now in its place: the
 * lists are drawn again when their counts arrive, which may be while someone is on one of their buttons.
 */
function redrawKeepingFocus(part: HTMLElement, redraw: () => void): void {
  const controls = () => [...part.querySelectorAll<HTMLElement>("button, input, select")];
  const focused = controls().find((control) => control === document.activeElement);
  const [name, place] = focused ? [focused.getAttribute("aria-label"), controls().indexOf(focused)] : [null, -1];
  redraw();
  if (!focused) return;
  const next = focused.isConnected ? focused : ((name ? controls().find((control) => control.getAttribute("aria-label") === name) : undefined) ?? controls()[place]);
  next?.focus();
}

/** What a theme's home page holds, in a few words: "Intro, Latest from Blog, Projects". */
const homeInWords = (state: ReadingState, home: HomeBlock[]): string => home.map((block) => (block.kind === "projects" ? "Projects" : blockText(state, block).name)).join(", ");

/** One choice of "Your home page shows": a radio with its title and line, and what it opens under it. */
function homeChoice(value: HomeShows["kind"], title: string, hint: string, checked: boolean, opens: Child[]): { element: HTMLElement; input: HTMLInputElement; panel: HTMLElement } {
  const input = h("input", { type: "radio", name: "home-shows", value, checked }) as HTMLInputElement;
  const panel = h("div", { class: "set-choice-panel" }, opens);
  panel.hidden = !checked;
  const element = h("div", { class: "set-choice" }, h("label", { class: "set-choice-label" }, input, h("span", { class: "set-label" }, h("span", {}, title), h("span", { class: "set-hint" }, hint))), panel);
  return { element, input, panel };
}

export function readingTab({ settings, theme }: Pick<SettingsData, "settings" | "theme">): SettingsTab {
  const initial = settings.reading;
  const state: ReadingState = { home: structuredClone(initial.home), sections: structuredClone(initial.sections), intro: settings.general.intro, pages: [], counts: new Map() };
  const startShows: HomeShows = initial.homeShows ?? { kind: "mix" };

  const homeCard = h("div", { class: "set-card" });
  /** False until loadLookups has filled state.pages. */
  let pagesLoaded = false;
  const sectionsCard = h("div", { class: "set-card" });
  const sectionsNote = h("p", { class: "set-note" });
  const addBlock = addButton("+ Add block", () => void addNewBlock());
  const allUsed = h("p", { class: "set-hint", hidden: true }, "Every block is on the home page. Remove one to add another.");
  const addSection = addButton("+ Add section", () => void addNewSection());
  const markChanged = () => homeCard.dispatchEvent(new Event("input", { bubbles: true }));

  // The blocks of Your own mix, put in order by dragging; the state follows each move.
  const blocks = sortableList({
    label: "Home page blocks",
    onMove: (from, to) => {
      const [moved] = state.home.splice(from, 1);
      state.home.splice(to, 0, moved!);
      markChanged();
      drawThemeHome();
    },
  });

  // "Your home page shows", as in WordPress's Reading settings.
  const latestSection = selectRow("Posts from", "Which section’s posts", startShows.kind === "latest" ? startShows.section : (sectionChoices(state, "post")[0]?.value ?? ""), sectionChoices(state, "post"));
  const homePage = selectRow("Page", undefined, startShows.kind === "page" ? startShows.entryId : "", [{ value: "", label: "Choose a page" }]);
  const firstPostSection = state.sections.find((section) => section.type === "post");
  const pageNote = h("p", { class: "set-hint" }, firstPostSection ? `Your posts keep their own list pages, such as ${firstPostSection.name} at ${firstPostSection.path}. Add them to the header menu in Appearance › Menus so visitors find them.` : "Add the pages visitors need to the header menu in Appearance › Menus.");
  const choices = [
    homeChoice("latest", "Your latest posts", "Like a blog: the newest posts first, older ones on the next pages", startShows.kind === "latest", [latestSection.element]),
    homeChoice("page", "A static page", "A page you wrote under Pages, such as a welcome or about page", startShows.kind === "page", [homePage.element, pageNote]),
    homeChoice("mix", "Your own mix", "Stack blocks, top to bottom: an intro, latest posts, projects, notes or a page", startShows.kind === "mix", [blocks.element, h("div", { class: "set-row" }, addBlock), allUsed, h("p", { class: "set-hint" }, "Drag a block by its handle to change the order.")]),
  ];
  const choiceGroup = h("div", { class: "set-choices", role: "radiogroup", "aria-label": "Your home page shows", tabindex: "-1" }, h("p", { class: "set-choices-title" }, "Your home page shows"), choices.map((choice) => choice.element));
  function showChosen(): void {
    for (const choice of choices) choice.panel.hidden = !choice.input.checked;
    drawThemeHome();
  }
  for (const choice of choices) choice.input.addEventListener("change", showChosen);
  const chosenKind = () => (choices.find((choice) => choice.input.checked)?.input.value ?? "mix") as HomeShows["kind"];
  function homeShowsWanted(): HomeShows {
    const kind = chosenKind();
    if (kind === "latest") return { kind, section: latestSection.select.value };
    if (kind === "page") return { kind, entryId: homePage.select.value };
    return { kind };
  }

  // The theme's own home page (home-projects-guide mockup), offered while the home page is another one.
  const themeHomeWords = h("span", { class: "set-hint" });
  const themeHomeButton = button("Use it", useThemeHome, { kind: "btn2" });
  const themeHomeRow = h("div", { class: "set-theme-home" }, h("span", { class: "set-label" }, h("span", {}, `${theme.name}’s own home page`), themeHomeWords), themeHomeButton);

  function drawThemeHome(): void {
    const own = ownThemeHome(theme, state.sections, state.home);
    themeHomeWords.textContent = homeInWords(state, own);
    // A theme may set out only blocks this site has no section for, which leaves nothing to offer.
    themeHomeRow.hidden = own.length === 0 || (chosenKind() === "mix" && homeFollowsTheme(theme, state));
  }

  /** Puts the theme's blocks in Your own mix. Like any change here, it is on the site after Save changes. */
  function useThemeHome(): void {
    const before = { home: state.home, chosen: choices.find((choice) => choice.input.checked)! };
    const mix = choices.find((choice) => choice.input.value === "mix")!;
    const put = (home: HomeBlock[], chosen: (typeof choices)[number]) => {
      state.home = home;
      chosen.input.checked = true;
      markChanged();
      showChosen();
      drawHome();
    };
    // A row picked up from the keyboard is dropped first: the list it belongs to is about to be another one.
    blocks.settle();
    put(ownThemeHome(theme, state.sections, state.home), mix);
    mix.input.focus();
    toast(`Your home page now follows ${theme.name}. Save changes to put it on your site.`, "info", () => {
      put(before.home, before.chosen);
      themeHomeButton.focus();
    });
  }

  const drawHome = () => redrawKeepingFocus(homeCard, drawHomeRows);
  const drawSections = () => redrawKeepingFocus(sectionsCard, drawSectionRows);

  function drawHomeRows(): void {
    blocks.draw(() =>
      state.home.map((block) =>
        blockRow(state, block, {
          edit: () => void editBlock(block),
          remove: () => {
            state.home.splice(state.home.indexOf(block), 1);
            markChanged();
            drawHome();
            addBlock.focus();
          },
        }),
      ),
    );
    const canAdd = addableKinds(state).length > 0;
    addBlock.disabled = !canAdd;
    allUsed.hidden = canAdd;
    // The page picker fills in once the pages have loaded; the choice saved before stays selected.
    const wantedPage = homePage.select.value || (startShows.kind === "page" ? startShows.entryId : "");
    // Until the pages arrive, the saved page keeps an option of its own, so a save in the meantime
    // sends it back unchanged rather than an empty choice.
    // As in WordPress, only a published page can be the home page.
    const choices = pageChoices({ ...state, pages: state.pages.filter((page) => page.status === "published") });
    // A saved page that is no longer published keeps its option too: the server accepts it unchanged,
    // and the home page shows the blocks until another page is chosen.
    const missing = wantedPage && !choices.some((choice) => choice.value === wantedPage) ? [{ value: wantedPage, label: pagesLoaded ? "A page that is no longer published" : "Loading pages…" }] : [];
    homePage.select.replaceChildren(...[{ value: "", label: "Choose a page" }, ...missing, ...choices].map((choice) => h("option", { value: choice.value }, choice.label)));
    homePage.select.value = wantedPage;
    homeCard.replaceChildren(choiceGroup, themeHomeRow);
    drawThemeHome();
  }

  async function editBlock(block: HomeBlock): Promise<void> {
    const edited = await blockDialog(state, block);
    if (!edited) return;
    state.home[state.home.indexOf(block)] = edited;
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

  function drawSectionRows(): void {
    drawThemeHome();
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

  const postsPerPage = selectRow(
    "Posts per list page",
    "The default for every section. Sections can override this in Appearance › Layouts.",
    String(initial.postsPerPage),
    [...new Set([...POSTS_PER_PAGE, initial.postsPerPage])].sort((a, b) => a - b).map((count) => ({ value: String(count), label: String(count) })),
  );
  const feeds = feedsGroup(initial, state.sections);
  const readingTime = switchRow("Show reading time", "Worked out from the word count; shown on posts, and in lists in some themes", initial.readingTime);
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
      h("section", { class: "set-group", "aria-label": "Home page" }, h("h2", { class: "set-group-title" }, "Home page"), homeCard, h("p", { class: "set-note" }, "The theme decides how each block looks. Some themes also follow the section’s layout from Appearance › Layouts.")),
      h("section", { class: "set-group", "aria-label": "Sections" }, h("h2", { class: "set-group-title" }, "Sections"), sectionsCard, sectionsNote),
      group("Lists", [postsPerPage.element, readingTime.element, valueRow("Last updated date", "Search engines and AI answers always read it. Some themes also show it on the page.", "Always")]),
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
    pagesLoaded = true;
    drawHome();
    drawSections();
  });

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    // A block picked up from the keyboard and moved, but not yet dropped, is saved where it now is.
    blocks.settle();
    const wanted: Partial<Reading> = {
      postsPerPage: Number(postsPerPage.select.value),
      feedContent: feeds.content.value as Reading["feedContent"],
      feedItems: Number(feeds.items.value) as Reading["feedItems"],
      readingTime: readingTime.input.checked,
      sections: state.sections,
      home: state.home,
      homeShows: homeShowsWanted(),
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
    const fields: Record<string, HTMLElement> = { postsPerPage: postsPerPage.select, feedContent: feeds.content, feedItems: feeds.items, sections: addSection, home: addBlock, homeShows: choiceGroup, path: addSection, name: addSection, description: addSection, closeAfterDays: closeAfter.select, holdFirst: holdFirst.select, nestDepth: nestDepth.select, "sharing.buttons": sharing.errorTarget(), "search.covers": searchCovers.first ?? siteSearch.input };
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
