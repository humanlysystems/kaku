// Projects (Projects mockup): cards in display order, filtered by the project's own status, reordered
// by dragging a handle, with Move up and Move down, or with the arrow keys on the handle.

import { api } from "../api";
import { stillLinked } from "../components/format";
import { listSkeleton, whileLoading } from "../components/lists-loading";
import { arrowIcon, kindYear, loadAllProjects, moveAmong, placeVisible, type ProjectRow, PROJECT_STATUSES, PROJECTS_PER_REQUEST, projectFields, projectPill, projectTile, saveOrder } from "../components/lists-projects";
import { itemActions } from "../components/item-actions";
import { type EntryWords, moveToTrash, TRASH_FILTER, type TrashList, trashView } from "../components/lists-trash";
import { rowMenu } from "../components/row-menu";
import { listPath, onChipClick, type QueryValues, writeListQuery } from "../components/lists-query";
import { searchBox } from "../components/lists-search";
import { chips, emptyState, errorMessage, linkButton, notice, pageHead, publishedMessage, toast } from "../components/ui";
import { h, replace, s } from "../dom";
import { href, navigateFromHere, type Screen, screenGuard } from "../router";
import { can } from "../session";

const DEFAULTS: QueryValues = { status: "all", q: "" };
const WORDS: EntryWords = { type: "project", title: "Projects", one: "project", many: "projects" };

interface ProjectsView {
  rows: ProjectRow[];
  trash: TrashList;
  status: string;
  q: string;
  /** Where the order shows on the site, from the project section in Settings › Reading. */
  sectionPath: string | null;
}

const gripIcon = () =>
  s("svg", { width: 12, height: 16, viewBox: "0 0 12 16", fill: "currentColor", "aria-hidden": "true" }, ...[3, 8, 13].flatMap((cy) => [s("circle", { cx: 3, cy, r: 1.5 }), s("circle", { cx: 9, cy, r: 1.5 })]));

function visibleRows(view: ProjectsView): ProjectRow[] {
  const needle = view.q.toLowerCase();
  return view.rows.filter((row) => {
    const fields = projectFields(row.fields_json);
    if (view.status !== "all" && fields.status !== view.status) return false;
    return !needle || row.title.toLowerCase().includes(needle) || fields.line.toLowerCase().includes(needle);
  });
}

function statusChips(view: ProjectsView, choose: (status: string) => void): HTMLElement {
  const statuses = [{ value: "all", label: "All" }, ...PROJECT_STATUSES, { value: TRASH_FILTER, label: "Trash" }];
  const items = statuses.map((status) => ({
    label: status.label,
    count: status.value === "all" ? view.rows.length : status.value === TRASH_FILTER ? view.trash.total : view.rows.filter((row) => projectFields(row.fields_json).status === status.value).length,
    to: listPath({ status: status.value, q: view.q }, DEFAULTS),
    current: view.status === status.value,
  }));
  const nav = chips("Filter projects by status", items);
  onChipClick(nav, (index) => choose(statuses[index]?.value ?? "all"));
  return nav;
}

interface CardActions {
  move: (id: string, step: number, focus: "up" | "down" | "grip") => void;
  dragStart: (card: HTMLElement, event: PointerEvent) => void;
  reload: () => Promise<unknown>;
}

/** Takes the project off the site and keeps it here as a draft; Publish in its form puts it back, so nothing is asked. */
async function unpublish(row: ProjectRow, reload: () => Promise<unknown>): Promise<void> {
  const stillHere = screenGuard();
  try {
    const { live, linkedFrom } = await api.post<{ live: boolean; linkedFrom: string[] }>(`/entries/${row.id}/unpublish`, { version: row.version });
    toast(`Unpublished. ${live ? "It is off your site." : "The site updates in a moment."}${stillLinked(linkedFrom)}`);
  } finally {
    // Also after a refusal: someone else saved the project, and only the list read again has its new version.
    if (stillHere()) await reload();
  }
}

/** Puts a draft on the site as it was last saved, as Publish in its form does. */
async function publish(row: ProjectRow, reload: () => Promise<unknown>): Promise<void> {
  const stillHere = screenGuard();
  try {
    const { live } = await api.post<{ live: boolean }>(`/entries/${row.id}/publish`, { version: row.version });
    toast(live ? "Published. It is on your site." : publishedMessage(live));
  } finally {
    // Also after a refusal, as in unpublish.
    if (stillHere()) await reload();
  }
}

function card(row: ProjectRow, position: number, count: number, visibleIndex: number, visibleCount: number, actions: CardActions): HTMLElement {
  const fields = projectFields(row.fields_json);
  const name = row.title || "Untitled";
  const onSite = row.status === "published";
  const moveButton = (up: boolean) =>
    h("button", { type: "button", class: "lists-move", dataset: { focus: up ? "up" : "down" }, "aria-label": `Move ${name} ${up ? "up" : "down"}`, disabled: up ? visibleIndex === 0 : visibleIndex === visibleCount - 1, onclick: () => actions.move(row.id, up ? -1 : 1, up ? "up" : "down") }, arrowIcon(up));
  const grip = h(
    "button",
    {
      type: "button",
      class: "lists-grip",
      dataset: { focus: "grip" },
      "aria-label": `Drag ${name} to reorder, position ${position} of ${count}`,
      "aria-roledescription": "draggable item",
      onkeydown: (event: KeyboardEvent) => {
        const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        actions.move(row.id, step, "grip");
      },
    },
    gripIcon(),
  );
  const ends = h("span", { class: "lists-project-actions" }, h("a", { class: "lists-edit", href: href(`/projects/${row.id}`), "aria-label": `Edit ${name}` }, "Edit"));
  const run = itemActions(`project/${row.id}`, ends, actions.reload);
  const dots = rowMenu(name, () => [
    { label: "Edit", href: href(`/projects/${row.id}`) },
    // A project without a page of its own is only a card in the projects list.
    ...(onSite && fields.ownPage ? [{ label: "View on site", href: row.live_path, newTab: true }] : []),
    onSite ? { label: "Unpublish", onPick: () => void run(dots, () => unpublish(row, actions.reload)) } : { label: "Publish", onPick: () => void run(dots, () => publish(row, actions.reload)) },
    { label: "Move to trash", danger: true, onPick: () => void run(dots, () => moveToTrash(WORDS, row, actions.reload)) },
  ]);
  ends.append(dots);
  const element = h(
    "li",
    { class: "lists-project", dataset: { id: row.id } },
    h(
      "div",
      { class: "lists-project-head" },
      h("span", { class: "lists-project-name" }, projectTile(name, row.icon_url), h("span", { class: "lists-project-text" }, h("span", { class: "lists-project-title" }, name), h("span", { class: "lists-project-group" }, fields.group), kindYear(fields) ? h("span", { class: "lists-project-group" }, kindYear(fields)) : null)),
      projectPill(fields.status),
    ),
    h("span", { class: "lists-project-line" }, fields.line),
    // On the site or not, apart from Active, Paused and Archived (home-projects-guide mockup).
    h("span", { class: ["lists-project-live", !onSite && "lists-project-off"] }, onSite ? "Published" : "Draft, not on your site"),
    h(
      "div",
      { class: "lists-project-foot" },
      h("span", { class: "lists-project-order" }, grip, moveButton(true), moveButton(false), h("span", { class: "lists-project-position" }, `${position} of ${count}`)),
      ends,
    ),
  );
  grip.addEventListener("pointerdown", (event) => actions.dragStart(element, event));
  return element;
}

/**
 * Drags a card by its handle: it swaps places with each card the pointer enters, then saves. The
 * listeners sit on the window rather than using pointer capture, because moving the card in the
 * DOM would release the capture mid-drag.
 */
function dragCard(list: HTMLElement, dragged: HTMLElement, event: PointerEvent, finish: (ids: string[]) => void): void {
  if (event.button !== 0) return;
  event.preventDefault();
  dragged.classList.add("lists-dragging");
  const onMove = (move: PointerEvent) => {
    if (move.pointerId !== event.pointerId) return;
    const target = document.elementFromPoint(move.clientX, move.clientY)?.closest<HTMLElement>(".lists-project");
    if (!target || target === dragged || target.parentElement !== list) return;
    const draggedFirst = Boolean(dragged.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
    list.insertBefore(dragged, draggedFirst ? target.nextSibling : target);
  };
  const onUp = (up: PointerEvent) => {
    if (up.pointerId !== event.pointerId) return;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    dragged.classList.remove("lists-dragging");
    finish(Array.from(list.children, (child) => (child as HTMLElement).dataset.id ?? ""));
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

function orderNote(sectionPath: string | null): HTMLElement {
  const where = sectionPath ? `the order on ${sectionPath} and in the home page’s projects block` : "the order on the projects list and in the home page’s projects block";
  return h("p", { class: "lists-note" }, `This order is ${where}. Drag a card by its handle, or use Move up and Move down; the new position is announced.`);
}

function projectsBoard(view: ProjectsView): HTMLElement[] {
  const chipsHolder = h("div", { class: "lists-chips" });
  const list = h("ol", { class: "lists-projects", "aria-label": "Projects in display order" });
  const announcer = h("p", { class: "vh", role: "status", "aria-live": "polite" });

  const trash = h("div", { class: "trash-view" });
  const note = orderNote(view.sectionPath);
  let trashPage = 1;

  /** Reads the projects and the trash again after one moved between them. */
  const reload = async (): Promise<void> => {
    const stillHere = screenGuard();
    const [rows, trashed] = await Promise.all([loadAllProjects(), loadTrash(trashPage)]);
    if (!stillHere()) return;
    Object.assign(view, { rows, trash: trashed });
    draw();
  };

  const draw = (focus?: { id: string; control: string }) => {
    replace(chipsHolder, statusChips(view, chooseStatus));
    const inTrash = view.status === TRASH_FILTER;
    trash.hidden = !inTrash;
    for (const part of [list, search, note]) part.hidden = inTrash;
    if (inTrash)
      return replace(
        trash,
        trashView(WORDS, view.trash, reload, { total: view.trash.total, page: trashPage, perPage: PROJECTS_PER_REQUEST, noun: WORDS.many, label: "Pages of projects in the trash", pathFor: () => listPath({ status: TRASH_FILTER }, DEFAULTS), onPage: (page) => ((trashPage = page), void reload()) }),
      );
    const visible = visibleRows(view);
    if (view.rows.length === 0) return replace(list, h("li", { class: "lists-empty" }, emptyState("No projects yet", "Add your first one with New project.")));
    if (visible.length === 0) return replace(list, h("li", { class: "lists-empty" }, emptyState("No projects match", "Try another search or status.")));
    replace(list, visible.map((row, index) => card(row, view.rows.indexOf(row) + 1, view.rows.length, index, visible.length, { move, dragStart, reload })));
    if (focus) list.querySelector<HTMLElement>(`[data-id="${focus.id}"] [data-focus="${focus.control}"]`)?.focus();
  };

  function chooseStatus(status: string): void {
    view.status = status;
    writeListQuery({ status, q: view.q }, DEFAULTS, "push");
    draw();
  }

  /** Applies a new order at once, then saves it in the background. */
  const commit = (next: ProjectRow[], movedId: string, focusControl?: string) => {
    const go = navigateFromHere();
    view.rows = next;
    draw(focusControl ? { id: movedId, control: focusControl } : undefined);
    const moved = next.find((row) => row.id === movedId);
    if (moved) announcer.textContent = `${moved.title || "Untitled"} moved to position ${next.indexOf(moved) + 1} of ${next.length}.`;
    void saveOrder(view.rows).catch(async (error: unknown) => {
      toast(errorMessage(error), "error");
      await go(listPath({ status: view.status, q: view.q }, DEFAULTS), { replace: true });
    });
  };

  function move(id: string, step: number, focusControl: string): void {
    const next = moveAmong(view.rows, visibleRows(view), id, step);
    if (next) commit(next, id, focusControl);
  }

  function dragStart(dragged: HTMLElement, event: PointerEvent): void {
    dragCard(list, dragged, event, (ids) => {
      const visible = visibleRows(view);
      const reordered = ids.map((id) => visible.find((row) => row.id === id)).filter((row): row is ProjectRow => Boolean(row));
      const changed = reordered.some((row, index) => row !== visible[index]);
      if (changed) commit(placeVisible(view.rows, visible, reordered), dragged.dataset.id ?? "");
    });
  }

  const search = searchBox("Search projects", view.q, (q) => {
    view.q = q;
    writeListQuery({ status: view.status, q }, DEFAULTS, "replace");
    draw();
  });

  draw();
  return [
    pageHead("Projects", { actions: [linkButton("New project", "/projects/new", { icon: "plus" })] }),
    h(
      "div",
      { class: "toolbar" },
      chipsHolder,
      search,
    ),
    list,
    trash,
    announcer,
    note,
  ];
}

/** One page of the trash; when its last project left, the page before it. */
async function loadTrash(page: number): Promise<TrashList> {
  const read = (wanted: number) => api.get<TrashList>(`/entries?type=project&status=${TRASH_FILTER}&perPage=${PROJECTS_PER_REQUEST}&page=${wanted}`);
  const list = await read(page);
  return list.entries.length || !list.total ? list : read(Math.ceil(list.total / PROJECTS_PER_REQUEST));
}

async function loadSectionPath(): Promise<string | null> {
  const data = await api.get<{ sections: { path: string; type: string }[] }>("/appearance");
  return data.sections.find((section) => section.type === "project")?.path ?? null;
}

const screen: Screen = {
  rail: "projects",
  render(context) {
    const loading = whileLoading("Loading projects", listSkeleton);
    if (!can("pagesProjects")) {
      loading.done(pageHead("Projects"), notice("Only owners and editors work on projects.", "warn"));
      return loading.element;
    }
    void Promise.all([loadAllProjects(), loadTrash(1), loadSectionPath()])
      .then(([rows, trash, sectionPath]) => loading.done(...projectsBoard({ rows, trash, sectionPath, status: context.query.get("status") ?? "all", q: context.query.get("q") ?? "" })))
      .catch((error: unknown) => loading.done(pageHead("Projects"), notice(errorMessage(error), "danger")));
    return loading.element;
  },
};

export default screen;
