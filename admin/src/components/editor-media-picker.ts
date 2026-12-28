// Choosing an image already in Media, for the body and for the cover. No mockup draws this picker, so
// it is the shared dialog card holding a grid of the library's images, newest first.

import { api } from "../api";
import { h, replace, uid } from "../dom";
import { button, emptyState, errorMessage, notice, showDialog } from "./ui";
import { type MediaItem, srcset } from "./upload";

interface MediaPage {
  media: MediaItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** Thumbnails are drawn about this wide, so the browser picks the smallest copy. */
const THUMB_SIZES = "160px";

const isImage = (item: MediaItem): boolean => item.mime.startsWith("image/");

function thumb(item: MediaItem, choose: (item: MediaItem) => void): HTMLElement {
  return h(
    "button",
    { type: "button", class: "ed-pick-item", "aria-label": item.alt ? `${item.alt} (${item.filename})` : item.filename, onclick: () => choose(item) },
    h("img", { src: item.url, srcset: item.variants.length ? srcset(item) : undefined, sizes: THUMB_SIZES, alt: "", loading: "lazy" }),
  );
}

/** Opens the picker and resolves with the chosen image, or null when it is closed. */
export function pickFromMedia(title = "Choose an image"): Promise<MediaItem | null> {
  return new Promise((resolve) => {
    const titleId = uid("picker");
    const dialog = h("dialog", { class: ["dialog", "ed-pick"], "aria-labelledby": titleId });
    const grid = h("div", { class: "ed-pick-grid" });
    const status = h("div", { class: "ed-pick-status" });
    let page = 0;
    let shown = 0;
    const close = (item: MediaItem | null) => {
      dialog.close();
      dialog.remove();
      resolve(item);
    };
    const more = button("Show more", () => void loadPage(), { kind: "btn2" });
    async function loadPage(): Promise<void> {
      more.disabled = true;
      try {
        const data = await api.get<MediaPage>(`/media?page=${page + 1}`);
        page = data.page;
        const images = data.media.filter(isImage);
        shown += images.length;
        grid.append(...images.map((item) => thumb(item, close)));
        const hasMore = page * data.pageSize < data.total;
        replace(status, shown === 0 && !hasMore ? emptyState("No images yet", "Upload one with the upload button next to this one.") : null, hasMore ? more : null);
      } catch (error) {
        replace(status, notice(errorMessage(error), "danger"));
      } finally {
        more.disabled = false;
      }
    }
    dialog.append(
      h("div", { class: "dialog-body" }, h("h2", { class: "dialog-title", id: titleId }, title), grid, status, h("div", { class: "dialog-actions" }, button("Cancel", () => close(null), { kind: "btn2" }))),
    );
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close(null);
    });
    showDialog(dialog);
    void loadPage();
  });
}

export interface ManyPickOptions {
  title: string;
  /** At most this many may be chosen, the room left in the gallery. */
  limit: number;
  /**
   * Picks files from the computer and uploads them; resolves with the uploaded images. `isWanted` turns false once the picker was
   * cancelled. `onPicked` runs once files were chosen: a browser may not say that its file dialog was cancelled.
   */
  upload: (isWanted: () => boolean, onPicked: () => void) => Promise<MediaItem[]>;
}

/**
 * Opens the picker for several images at once, for a gallery (EditorPlusMenu mockup: "Gallery picks
 * several images from Media or uploads new ones"). Each thumbnail is a toggle; Upload images adds new
 * files to what is ticked. Resolves with the images in the order they were chosen, or [] when closed.
 */
export function pickManyFromMedia(options: ManyPickOptions): Promise<MediaItem[]> {
  return new Promise((resolve) => {
    const titleId = uid("picker");
    const dialog = h("dialog", { class: ["dialog", "ed-pick"], "aria-labelledby": titleId });
    const grid = h("div", { class: "ed-pick-grid" });
    const status = h("div", { class: "ed-pick-status" });
    const chosen: MediaItem[] = [];
    let page = 0;
    let shown = 0;
    let isOpen = true;
    const close = (items: MediaItem[]) => {
      isOpen = false;
      dialog.close();
      dialog.remove();
      resolve(items);
    };
    /** Files on their way: they are added together with what is ticked, so the dialog waits for them. */
    let isUploading = false;
    const add = button("Add photos", () => close(chosen), { disabled: true });
    const toggle = (item: MediaItem, control: HTMLElement) => {
      const at = chosen.findIndex((picked) => picked.id === item.id);
      if (at >= 0) chosen.splice(at, 1);
      else if (chosen.length < options.limit) chosen.push(item);
      control.setAttribute("aria-pressed", String(chosen.some((picked) => picked.id === item.id)));
      add.disabled = isUploading || chosen.length === 0;
      add.textContent = chosen.length ? `Add ${chosen.length} ${chosen.length === 1 ? "photo" : "photos"}` : "Add photos";
    };
    const more = button("Show more", () => void loadPage(), { kind: "btn2" });
    async function loadPage(): Promise<void> {
      more.disabled = true;
      try {
        const data = await api.get<MediaPage>(`/media?page=${page + 1}`);
        page = data.page;
        const images = data.media.filter(isImage);
        shown += images.length;
        grid.append(
          ...images.map((item) => {
            const control = thumb(item, () => toggle(item, control));
            control.setAttribute("aria-pressed", "false");
            return control;
          }),
        );
        const hasMore = page * data.pageSize < data.total;
        replace(status, shown === 0 && !hasMore ? emptyState("No images yet", "Upload some with Upload images.") : null, hasMore ? more : null);
      } catch (error) {
        replace(status, notice(errorMessage(error), "danger"));
      } finally {
        more.disabled = false;
      }
    }
    const holdFor = (uploading: boolean) => {
      isUploading = upload.disabled = uploading;
      add.disabled = isUploading || chosen.length === 0;
    };
    const upload: HTMLButtonElement = button(
      "Upload images",
      () => {
        void options
          .upload(() => isOpen, () => holdFor(true))
          .then((items) => void (items.length && close([...chosen, ...items].slice(0, options.limit))))
          .finally(() => holdFor(false));
      },
      { kind: "btn2", icon: "upload" },
    );
    dialog.append(
      h(
        "div",
        { class: "dialog-body" },
        h("h2", { class: "dialog-title", id: titleId }, options.title),
        grid,
        status,
        h("div", { class: "dialog-actions" }, button("Cancel", () => close([]), { kind: "btn2" }), upload, add),
      ),
    );
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close([]);
    });
    showDialog(dialog);
    void loadPage();
  });
}
