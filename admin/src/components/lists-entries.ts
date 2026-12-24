// The Posts, Notes and Pages lists (Posts, PostsPaged, Notes and Pages mockups): status chips with counts, search,
// filters, a table and the pager. The view lives in the address; changing it reloads only the data.

import { api, query } from "../api";
import { type Child, h, replace, s } from "../dom";
import type { ScreenContext } from "../router";
import { can } from "../session";
import { chips, emptyState, errorMessage, linkButton, notice, pageHead } from "./ui";
import { listSkeleton, whileLoading } from "./lists-loading";
import { DEFAULT_PER_PAGE, PER_PAGE_CHOICES, pager } from "./lists-pager";
import { intParam, listPath, onChipClick, type QueryValues, writeListQuery } from "./lists-query";
import { inlineSelect, searchBox } from "./lists-search";

export type EntryStatus = "draft" | "scheduled" | "published";

export interface EntryRow {
  id: string;
  title: string;
  slug: string;
  public_path: string;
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
  counts: Partial<Record<EntryStatus | typeof PINNED_FILTER, number>>;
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
  /** Hands the screen a way to load the list again after it changed an entry. */
  connect?: (reload: () => void) => void;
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
  api.get<EntryList>(`/entries${query({ type, status: state.status === "all" ? undefined : state.status, q: state.q, section: state.section, category: state.category, page: state.page, perPage: state.perPage })}`);

function statusChips(config: EntryListConfig, state: ListState, counts: EntryList["counts"], choose: (status: string) => void): HTMLElement {
  // Pinned posts are counted under their status too, so All adds up the statuses only.
  const total = Object.entries(counts).reduce((sum, [key, n]) => (key === PINNED_FILTER ? sum : sum + (n ?? 0)), 0);
  const items = config.statuses.map((status) => ({
    label: status.label,
    count: status.value === "all" ? total : (counts[status.value] ?? 0),
    to: listPath({ ...state, status: status.value, page: 1 }, DEFAULTS),
    current: state.status === status.value,
  }));
  const nav = chips(`Filter ${config.many} by status`, items);
  onChipClick(nav, (index) => choose(config.statuses[index]?.value ?? "all"));
  return nav;
}

function table(config: EntryListConfig, rows: EntryRow[], lookups: ListLookups): HTMLElement {
  return h(
    "table",
    { class: "tbl" },
    h("thead", {}, h("tr", {}, config.columns.map((column) => h("th", { scope: "col", class: column.className }, column.label)))),
    h("tbody", {}, rows.map((row) => h("tr", {}, config.columns.map((column) => column.cell(row, lookups))))),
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
  let latestRequest = 0;
  const chipsHolder = h("div", { class: "lists-chips" });
  const summary = h("span", { class: "lists-summary" });
  const results = h("section", { class: ["panel", "lists-table"], "aria-label": config.title });

  const show = (data: EntryList) => {
    if (config.summary) summary.textContent = config.summary(data.counts);
    replace(chipsHolder, statusChips(config, state, data.counts, (status) => change({ status, page: 1 }, "push")));
    replace(
      results,
      h("div", { class: "panel-scroll" }, data.entries.length ? table(config, data.entries, lookups) : emptyRows(config, state)),
      pager({
        total: data.total,
        page: state.page,
        perPage: state.perPage,
        noun: config.many,
        label: `Pages of ${config.many}`,
        pathFor: (page) => listPath({ ...state, page }, DEFAULTS),
        onPage: (page) => change({ page }, "push"),
        onPerPage: (perPage) => change({ perPage, page: 1 }, "push"),
      }),
    );
  };

  /** Loads the current view; an answer to an older request is dropped. */
  const load = async (): Promise<void> => {
    const request = ++latestRequest;
    results.setAttribute("aria-busy", "true");
    try {
      const data = await fetchList(config.type, state);
      if (request === latestRequest) show(data);
    } catch (error) {
      if (request === latestRequest) replace(results, notice(errorMessage(error), "danger"));
    } finally {
      if (request === latestRequest) results.removeAttribute("aria-busy");
    }
  };

  const change = (next: Partial<ListState>, mode: "push" | "replace") => {
    state = { ...state, ...next };
    writeListQuery({ ...state }, DEFAULTS, mode);
    void load();
  };

  const toolbar = () =>
    h(
      "div",
      { class: "toolbar" },
      chipsHolder,
      h(
        "div",
        { class: "toolbar-group" },
        searchBox(`Search ${config.many}`, state.q, (q) => change({ q, page: 1 }, "replace")),
        config.filters && can("menusTheme")
          ? inlineSelect("Section", state.section, [{ value: "", label: "All" }, ...lookups.sections.filter((section) => section.type === "post").map((section) => ({ value: section.path, label: section.name }))], (section) => change({ section, page: 1 }, "push"))
          : null,
        config.filters ? inlineSelect("Category", state.category, [{ value: "", label: "All" }, ...lookups.categories.map((term) => ({ value: term.slug, label: term.name }))], (category) => change({ category, page: 1 }, "push")) : null,
      ),
    );

  const head = (): Child => pageHead(config.title, { actions: [config.newLabel && config.newPath ? linkButton(config.newLabel, config.newPath, { icon: "plus" }) : summary] });
  config.connect?.(() => void load());

  void Promise.all([loadLookups(config), fetchList(config.type, state)])
    .then(([loaded, data]) => {
      lookups = loaded;
      show(data);
      loading.done(head(), config.before ?? null, toolbar(), results, h("p", { class: "lists-note" }, config.note));
    })
    .catch((error: unknown) => loading.done(head(), notice(errorMessage(error), "danger")));
  return loading.element;
}
