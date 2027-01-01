// The Posts, Notes and Pages lists (Posts, PostsPaged, Notes and Pages mockups): status chips with counts, search,
// filters, a table and the pager. The view lives in the address; changing it reloads only the data.

import { api, query } from "../api";
import { type Child, h, replace, s } from "../dom";
import { href, type ScreenContext, screenGuard } from "../router";
import { can } from "../session";
import { chips, emptyState, errorMessage, linkButton, notice, pageHead } from "./ui";
import { listSkeleton, newestLoad, whileLoading } from "./lists-loading";
import { itemActions } from "./item-actions";
import { moveToTrash, nameOf, TRASH_FILTER, type TrashList, trashView } from "./lists-trash";
import { DEFAULT_PER_PAGE, pageInstead, PER_PAGE_CHOICES, pager } from "./lists-pager";
import { intParam, listPath, onChipClick, type QueryValues, writeListQuery } from "./lists-query";
import { inlineSelect, searchBox } from "./lists-search";
import { rowMenu } from "./row-menu";

export type EntryStatus = "draft" | "scheduled" | "published";

export interface EntryRow {
  id: string;
  title: string;
  slug: string;
  public_path: string;
  /** Where visitors reach it, while a new address waits to be published. */
  live_path: string;
  section: string | null;
  status: EntryStatus;
  published_at: string | null;
  scheduled_for: string | null;
  updated_at: string;
  category: string | null;
  /** 1 when the post is pinned to the top of its section. */
  pinned?: number;
  /** The entry's tags, in name order. */
  tags?: string[];
  /** A note's text as one line, which stands in for its title. */
  label?: string;
}

/** The grey "Pinned" label beside a pinned post's or note's title, with the mockup's pin. */
export const pinnedLabel = (): HTMLElement =>
  h(
    "span",
    { class: ["pill", "pill-draft", "lists-pinned"] },
    s("svg", { "aria-hidden": "true", width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" }, s("path", { d: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z" })),
    "Pinned",
  );

/** The Pinned chip of Posts (PostsPinned mockup) filters like a status but counts across them. */
export const PINNED_FILTER = "pinned";

export interface EntryList {
  entries: EntryRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Partial<Record<"all" | EntryStatus | typeof PINNED_FILTER | typeof TRASH_FILTER, number>>;
}

interface MenuLink {
  label: string;
  url: string;
  children: MenuLink[];
}

/** What the table needs besides the rows: section names, categories and menus. */
export interface ListLookups {
  sections: { path: string; name: string; type: string }[];
  categories: { name: string; slug: string }[];
  menus: { header: MenuLink[]; footer: MenuLink[] };
}

export interface Column {
  /** The header; a column of row actions passes a visually hidden label. */
  label: Child;
  /** Width and alignment class for the header cell. */
  className?: string;
  cell: (row: EntryRow, lookups: ListLookups) => HTMLElement;
}

export interface EntryListConfig {
  type: "post" | "page" | "note";
  title: string;
  /** Plural and singular nouns: "posts", "post". */
  many: string;
  one: string;
  /** The New button; notes have none, since the quick box above the list writes them. */
  newLabel?: string;
  newPath?: string;
  /** A line beside the title in place of the New button, from the status counts ("6 published, 2 drafts"). */
  summary?: (counts: EntryList["counts"]) => string;
  /** Placed between the title and the list, as the Notes screen's quick box. */
  before?: Child;
  /** How the empty list says where the first entry comes from, when there is no New button. */
  firstHint?: string;
  /** Where Edit in a row's menu goes. */
  editPath: (row: EntryRow) => string;
  /** Opens a row on this screen instead, as Notes does in its box. */
  openHere?: (row: EntryRow) => Promise<unknown>;
  /** Hands the screen a way to load the list again after it changed an entry. */
  connect?: (reload: () => Promise<void>) => void;
  statuses: { value: "all" | EntryStatus | typeof PINNED_FILTER; label: string }[];
  /** Posts filter by section and category; pages do not. */
  filters: boolean;
  columns: Column[];
  /** A line under the table on how the list works. */
  note: Child;
}

interface ListState {
  status: string;
  q: string;
  section: string;
  category: string;
  page: number;
  perPage: number;
}

const DEFAULTS: QueryValues = { status: "all", q: "", section: "", category: "", page: 1, perPage: DEFAULT_PER_PAGE };

function readState(params: URLSearchParams): ListState {
  return {
    status: params.get("status") ?? "all",
    q: params.get("q") ?? "",
    section: params.get("section") ?? "",
    category: params.get("category") ?? "",
    page: intParam(params, "page", 1),
    perPage: intParam(params, "perPage", DEFAULT_PER_PAGE, PER_PAGE_CHOICES),
  };
}

const EMPTY_LOOKUPS: ListLookups = { sections: [], categories: [], menus: { header: [], footer: [] } };

/** Sections and menus come from Appearance, which only owners and editors may read. */
async function loadLookups(config: EntryListConfig): Promise<ListLookups> {
  const [appearance, terms] = await Promise.all([
    can("menusTheme") ? api.get<Pick<ListLookups, "sections" | "menus">>("/appearance") : null,
    config.filters ? api.get<{ terms: ListLookups["categories"] }>("/terms?kind=category") : null,
  ]);
  return { sections: appearance?.sections ?? [], menus: appearance?.menus ?? EMPTY_LOOKUPS.menus, categories: terms?.terms ?? [] };
}

const fetchList = (type: string, state: ListState) =>
  api.get<EntryList>(
    `/entries${query({ type, status: state.status === "all" ? undefined : state.status, ...(state.status === TRASH_FILTER ? {} : { q: state.q, section: state.section, category: state.category }), page: state.page, perPage: state.perPage })}`,
  );

function statusChips(config: EntryListConfig, state: ListState, counts: EntryList["counts"], choose: (status: string) => void): HTMLElement {
  const filters = [...config.statuses, { value: TRASH_FILTER, label: "Trash" } as const];
  const items = filters.map((status) => ({
    label: status.label,
    count: counts[status.value] ?? 0,
    to: listPath({ ...state, status: status.value, page: 1 }, DEFAULTS),
    current: state.status === status.value,
  }));
  const nav = chips(`Filter ${config.many} by status`, items);
  onChipClick(nav, (index) => choose(filters[index]?.value ?? "all"));
  return nav;
}

/** The "…" menu at the end of a row (gallery-trash-publish mockup). */
function actionsCell(config: EntryListConfig, row: EntryRow, reload: () => Promise<unknown>): HTMLElement {
  const { openHere } = config;
  const cell = h("td", { class: "lists-actions" });
  const run = itemActions(`${config.type}/${row.id}`, cell, reload);
  const dots = rowMenu(nameOf(config, row), () => [
    {
      label: "Edit",
      href: href(config.editPath(row)),
      ...(openHere ? { onPick: (event: MouseEvent) => (event.preventDefault(), void run(dots, () => openHere(row))) } : {}),
    },
    ...(config.type === "post" && row.scheduled_for ? [{ label: "Manage schedule", href: href(`${config.editPath(row)}?open=schedule`) }] : []),
    ...(row.status === "published" ? [{ label: "View on site", href: row.live_path, newTab: true }] : []),
    { label: "Move to trash", danger: true, onPick: () => void run(dots, () => moveToTrash(config, row, reload)) },
  ]);
  cell.append(dots);
  return cell;
}

function table(config: EntryListConfig, rows: EntryRow[], lookups: ListLookups, reload: () => Promise<unknown>): HTMLElement {
  return h(
    "table",
    { class: "tbl" },
    h("thead", {}, h("tr", {}, config.columns.map((column) => h("th", { scope: "col", class: column.className }, column.label)), h("th", { scope: "col", class: "lists-col-actions" }, h("span", { class: "vh" }, "Actions")))),
    h("tbody", {}, rows.map((row) => h("tr", {}, config.columns.map((column) => column.cell(row, lookups)), actionsCell(config, row, reload)))),
  );
}

function emptyRows(config: EntryListConfig, state: ListState): HTMLElement {
  const filtered = state.status !== "all" || state.q || state.section || state.category;
  return filtered ? emptyState(`No ${config.many} match`, "Try another search or filter.") : emptyState(`No ${config.many} yet`, config.firstHint ?? `Your first ${config.one} starts with ${config.newLabel}.`);
}

/** Draws the list screen for posts or pages. */
export function entryListScreen(config: EntryListConfig, context: ScreenContext): HTMLElement {
  const loading = whileLoading(`Loading ${config.many}`, listSkeleton);
  let state = readState(context.query);
  let lookups = EMPTY_LOOKUPS;
  const inOrder = newestLoad();
  const chipsHolder = h("div", { class: "lists-chips" });
  const summary = h("span", { class: "lists-summary" });
  const results = h("section", { class: ["panel", "lists-table"], "aria-label": config.title });

  const trash = h("div", { class: "trash-view" });
  const filters = h("div", { class: "toolbar-group" });
  const note = h("p", { class: "lists-note" }, config.note);

  const pagerFor = (data: EntryList) => ({
    total: data.total,
    page: state.page,
    perPage: state.perPage,
    noun: config.many,
    label: `Pages of ${config.many}`,
    pathFor: (page: number) => listPath({ ...state, page }, DEFAULTS),
    onPage: (page: number) => change({ page }, "push"),
    onPerPage: (perPage: number) => change({ perPage, page: 1 }, "push"),
  });

  const show = (data: EntryList) => {
    const inTrash = state.status === TRASH_FILTER;
    trash.hidden = !inTrash;
    for (const part of [results, filters, note]) part.hidden = inTrash;
    if (config.summary) summary.textContent = config.summary(data.counts);
    replace(chipsHolder, statusChips(config, state, data.counts, (status) => change({ status, page: 1 }, "push")));
    if (inTrash) replace(trash, trashView(config, data as unknown as TrashList, load, pagerFor(data)));
    else replace(results, h("div", { class: "panel-scroll" }, data.entries.length ? table(config, data.entries, lookups, load) : emptyRows(config, state)), pager(pagerFor(data)));
  };

  const stillHere = screenGuard();
  const read = async (isWanted: () => boolean): Promise<EntryList> => {
    const data = await fetchList(config.type, state);
    const page = pageInstead(data, data.entries.length, state.page);
    // The address belongs to the screen that is open now.
    if (page === null || !isWanted() || !stillHere()) return data;
    state = { ...state, page };
    writeListQuery({ ...state }, DEFAULTS, "replace");
    return fetchList(config.type, state);
  };

  /** Loads the current view; an answer to an older request is dropped. */
  const load = (): Promise<void> =>
    inOrder(async (isNewest) => {
      results.setAttribute("aria-busy", "true");
      try {
        const data = await read(isNewest);
        if (isNewest()) show(data);
      } catch (error) {
        if (isNewest()) replace(state.status === TRASH_FILTER ? trash : results, notice(errorMessage(error), "danger"));
      } finally {
        if (isNewest()) results.removeAttribute("aria-busy");
      }
    });

  const change = (next: Partial<ListState>, mode: "push" | "replace") => {
    state = { ...state, ...next };
    writeListQuery({ ...state }, DEFAULTS, mode);
    void load();
  };

  const toolbar = () => {
    filters.append(
      ...[
        searchBox(`Search ${config.many}`, state.q, (q) => change({ q, page: 1 }, "replace")),
        config.filters && can("menusTheme")
          ? inlineSelect("Section", state.section, [{ value: "", label: "All" }, ...lookups.sections.filter((section) => section.type === "post").map((section) => ({ value: section.path, label: section.name }))], (section) => change({ section, page: 1 }, "push"))
          : null,
        config.filters ? inlineSelect("Category", state.category, [{ value: "", label: "All" }, ...lookups.categories.map((term) => ({ value: term.slug, label: term.name }))], (category) => change({ category, page: 1 }, "push")) : null,
      ].filter((part): part is HTMLElement => part !== null),
    );
    return h("div", { class: "toolbar" }, chipsHolder, filters);
  };

  const head = (): Child => pageHead(config.title, { actions: [config.newLabel && config.newPath ? linkButton(config.newLabel, config.newPath, { icon: "plus" }) : summary] });
  config.connect?.(load);

  void Promise.all([loadLookups(config), read(() => true)])
    .then(([loaded, data]) => {
      if (!stillHere()) return;
      lookups = loaded;
      show(data);
      loading.done(head(), config.before ?? null, toolbar(), results, trash, note);
    })
    .catch((error: unknown) => loading.done(head(), notice(errorMessage(error), "danger")));
  return loading.element;
}
