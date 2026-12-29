// The media library (Media mockup): files by folder, the ones missing alt text, and the trash; a grid
// of previews beside the selected file's panel. Upload with the button or by dropping files anywhere
// on the screen; each file shows as a tile until it is in.

import { api, query } from "../api";
import { fileSize } from "../components/format";
import { mediaSkeleton, newestLoad, whileLoading } from "../components/lists-loading";
import { pageInstead, pager } from "../components/lists-pager";
import { intParam, listPath, type QueryValues, writeListQuery } from "../components/lists-query";
import { altTurn, mediaDetail, takeAlts, TRASH_DAYS } from "../components/media-detail";
import { pictureCheck } from "../components/media-check";
import { mediaTile, type MediaRow, type PendingUpload, uploadTile } from "../components/media-grid";
import { emptyState, errorMessage, notice, toast } from "../components/ui";
import { pickFiles, uploadFile } from "../components/upload";
import { h, replace, s } from "../dom";
import { router, type Screen } from "../router";
import { refreshRail } from "../shell";

/** R2's included storage (docs/design.md, "Install, open source and cost"), shown as the room there is. */
const INCLUDED_STORAGE = "10 GB";
/** The order of the folder filters in the mockup; any other folder follows, A to Z. */
const FOLDER_ORDER = ["posts", "pages", "projects", "library"];
const DEFAULTS: QueryValues = { show: "all", page: 1 };

interface MediaListing {
  media: MediaRow[];
  total: number;
  page: number;
  pageSize: number;
  folders: { folder: string; n: number }[];
  library: { files: number; bytes: number; missingAlt: number };
}

/** What the grid shows: everything, one top folder ("folder:posts"), files missing alt text, or the trash. */
interface MediaView {
  show: string;
  page: number;
  selectedId: string | null;
}

function listQuery(view: MediaView): string {
  const folder = view.show.startsWith("folder:") ? view.show.slice("folder:".length) : undefined;
  return `/media${query({ folder, missingAlt: view.show === "missing" ? 1 : undefined, trash: view.show === "trash" ? 1 : undefined, page: view.page })}`;
}

/** Entry folders such as "posts/notes-on-slow-mornings" group under their top folder, "posts/". */
function topFolders(folders: MediaListing["folders"]): string[] {
  const place = (folder: string): number => (FOLDER_ORDER.includes(folder) ? FOLDER_ORDER.indexOf(folder) : FOLDER_ORDER.length);
  return [...new Set(folders.map((row) => row.folder.split("/")[0] ?? "").filter(Boolean))].sort((a, b) => place(a) - place(b) || a.localeCompare(b));
}

const uploadIcon = () => s("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.4, "aria-hidden": "true" }, s("path", { d: "M12 19V6M6 11l6-6 6 6" }));

class MediaLibrary {
  private data: MediaListing | null = null;
  private uploads: PendingUpload[] = [];
  private uploadKey = 0;
  private readonly inOrder = newestLoad();
  /** Counts the files the person opened and the lists they asked for. */
  private choices = 0;
  /** An uploaded file that opens with the next list, unless the person chose something since. */
  private arrived: { id: string; choices: number } | null = null;
  /** The file in the panel. */
  private shownId: string | null = null;
  private readonly usage = h("span", { class: "media-usage" });
  private readonly filters = h("div", { class: "media-filters", role: "group", "aria-label": "Show files from" });
  private readonly grid = h("section", { class: "media-grid", "aria-label": "Files" });
  private readonly detail = h("div", { class: "media-detail-holder" });
  private readonly footer = h("div");

  constructor(
    private view: MediaView,
    private readonly isCurrent: () => boolean,
  ) {}

  /** The whole screen, with dropping files anywhere on it starting an upload. */
  render(): HTMLElement[] {
    const header = h(
      "header",
      { class: "page-head" },
      h("div", { class: "page-head-text" }, h("h1", { class: "page-title" }, "Media"), this.usage),
      h("button", { type: "button", class: "btn", onclick: () => void pickFiles().then((files) => this.upload(files)) }, uploadIcon(), "Upload"),
    );
    return [header, pictureCheck(() => this.load()), this.filters, h("div", { class: "media-body" }, h("div", { class: "media-main" }, this.grid, this.footer), this.detail)];
  }

  load(): Promise<void> {
    return this.inOrder((isNewest) => this.loadView(isNewest));
  }

  private async loadView(isNewest: () => boolean): Promise<void> {
    const turn = altTurn();
    this.grid.setAttribute("aria-busy", "true");
    try {
      let data = await api.get<MediaListing>(listQuery(this.view));
      const page = pageInstead(data, data.media.length, this.view.page);
      if (page !== null && isNewest() && this.isCurrent()) {
        this.view.page = page;
        writeListQuery({ show: this.view.show, page }, DEFAULTS, "replace");
        data = await api.get<MediaListing>(listQuery(this.view));
      }
      // Drawn after the person left, its alt text box would take over a save from the screen open now.
      if (!isNewest() || !this.isCurrent()) return;
      takeAlts(data.media, turn);
      this.data = data;
      const { arrived } = this;
      this.arrived = null;
      // A file whose alt text is being typed stays open as well.
      if (arrived?.choices === this.choices && !this.typingAlt() && data.media.some((item) => item.id === arrived.id)) this.view.selectedId = arrived.id;
      // So does the text of a file that is no longer on this page or in this list.
      if (!this.typingAlt() && !data.media.some((item) => item.id === this.view.selectedId)) this.view.selectedId = data.media[0]?.id ?? null;
      this.draw();
    } catch (error) {
      if (isNewest()) replace(this.grid, notice(errorMessage(error), "danger"));
    } finally {
      if (isNewest()) this.grid.removeAttribute("aria-busy");
    }
  }

  private draw(): void {
    const data = this.data;
    if (!data) return;
    this.usage.textContent = `${data.library.files} ${data.library.files === 1 ? "file" : "files"} · ${fileSize(data.library.bytes)} used of ${INCLUDED_STORAGE}`;
    this.drawFilters(data);
    this.drawGrid(data);
    replace(
      this.footer,
      pager({
        total: data.total,
        page: this.view.page,
        perPage: data.pageSize,
        noun: "files",
        label: "Pages of files",
        pathFor: (page) => listPath({ show: this.view.show, page }, DEFAULTS),
        onPage: (page) => this.change({ page }),
      }),
    );
    // The list is read again after every upload, and someone may be typing the alt text of the file that is open.
    const typing = this.typingAlt();
    this.drawDetail();
    const box = typing?.id === this.view.selectedId ? this.detail.querySelector<HTMLTextAreaElement>(".media-alt") : null;
    if (!typing || !box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(typing.start, typing.end);
  }

  /** The file whose alt text has the focus, and where the cursor is in it. */
  private typingAlt(): { id: string | null; start: number; end: number } | null {
    const box = this.detail.querySelector<HTMLTextAreaElement>(".media-alt");
    return box && box === document.activeElement ? { id: this.shownId, start: box.selectionStart, end: box.selectionEnd } : null;
  }

  private drawFilters(data: MediaListing): void {
    const choices = [{ value: "all", label: "All" }, ...topFolders(data.folders).map((folder) => ({ value: `folder:${folder}`, label: `${folder}/` })), { value: "missing", label: `Missing alt text · ${data.library.missingAlt}` }, { value: "trash", label: "Trash" }];
    replace(
      this.filters,
      choices.map((choice) => h("button", { type: "button", class: "media-filter", "aria-pressed": this.view.show === choice.value ? "true" : "false", onclick: () => this.change({ show: choice.value, page: 1 }) }, choice.label)),
    );
  }

  private drawGrid(data: MediaListing): void {
    const tiles = data.media.map((item) => mediaTile(item, item.id === this.view.selectedId, (chosen) => this.select(chosen.id)));
    const pending = this.uploads.map(uploadTile);
    if (tiles.length || pending.length) return replace(this.grid, pending, tiles);
    const empty: Record<string, [string, string]> = {
      trash: ["The trash is empty", `Files moved to the trash stay here for ${TRASH_DAYS} days.`],
      missing: ["Every image has alt text", "Images without a description show up here."],
    };
    // show comes from the address, so only the table's own keys count.
    const [title, text] = (Object.hasOwn(empty, this.view.show) ? empty[this.view.show] : undefined) ?? ["No files here yet", "Upload images or PDFs, or drop them on this page."];
    replace(this.grid, h("div", { class: "media-empty" }, emptyState(title, text)));
  }

  private drawDetail(): void {
    const item = this.data?.media.find((candidate) => candidate.id === this.view.selectedId);
    if (!item && this.typingAlt()) return;
    this.shownId = item?.id ?? null;
    replace(this.detail, item ? mediaDetail(item, { moved: () => this.afterMove() }) : null);
  }

  private select(id: string): void {
    this.choices += 1;
    this.view.selectedId = id;
    this.grid.querySelectorAll<HTMLButtonElement>(".media-tile[data-id]").forEach((tile) => tile.setAttribute("aria-pressed", tile.dataset.id === id ? "true" : "false"));
    this.drawDetail();
  }

  private change(next: Partial<MediaView>): void {
    this.choices += 1;
    this.view = { ...this.view, ...next };
    writeListQuery({ show: this.view.show, page: this.view.page }, DEFAULTS, "push");
    void this.load();
  }

  /** The file moved is not in the new list, which then opens its first one. A file chosen since stays open. */
  private async afterMove(): Promise<void> {
    void refreshRail();
    await this.load();
  }

  /** Uploads one file after another; the server limits uploads per hour, so they never race. */
  async upload(files: File[]): Promise<void> {
    const queued = files.map((file) => ({ file, pending: { key: ++this.uploadKey, name: file.name } }));
    this.uploads.push(...queued.map((entry) => entry.pending));
    if (this.data) this.drawGrid(this.data);
    const openedOn = router.opened;
    const { choices } = this;
    for (const { file, pending } of queued) {
      try {
        const media = await uploadFile(file, { place: "library" }, { openedOn });
        this.arrived = { id: media.id, choices };
      } catch (error) {
        toast(`${file.name}: ${errorMessage(error)}`, "error");
      }
      this.uploads = this.uploads.filter((upload) => upload.key !== pending.key);
      await this.load();
    }
    await refreshRail();
  }
}

/** Lets files dropped anywhere on the screen upload, with an outline while they are held over it. */
function acceptDrops(area: HTMLElement, library: MediaLibrary): void {
  const holdsFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  area.addEventListener("dragover", (event) => {
    if (!holdsFiles(event)) return;
    event.preventDefault();
    area.classList.add("media-dropping");
  });
  area.addEventListener("dragleave", (event) => {
    if (!area.contains(event.relatedTarget as Node | null)) area.classList.remove("media-dropping");
  });
  area.addEventListener("drop", (event) => {
    if (!holdsFiles(event)) return;
    event.preventDefault();
    area.classList.remove("media-dropping");
    void library.upload(Array.from(event.dataTransfer?.files ?? []));
  });
}

const screen: Screen = {
  rail: "media",
  render(context) {
    const loading = whileLoading("Loading media", mediaSkeleton, "lists-screen media-screen");
    const library = new MediaLibrary({ show: context.query.get("show") ?? "all", page: intParam(context.query, "page", 1), selectedId: null }, context.isCurrent);
    acceptDrops(loading.element, library);
    void library.load().then(() => loading.done(...library.render()));
    return loading.element;
  },
};

export default screen;
