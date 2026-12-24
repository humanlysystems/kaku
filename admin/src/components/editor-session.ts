// One open entry in the editor: the writing column, autosave, and the Revisions, compare and Publish
// views that take its place. The screen module (screens/editor.ts) loads the entry and hands it here.

import { onlyPhotos, photoSources, readBody } from "../../../src/content/body";
import { api, ApiError } from "../api";
import { h, replace, uid } from "../dom";
import { navigate, router } from "../router";
import { can, session } from "../session";
import { Autosave, type SaveState } from "./editor-autosave";
import { type Bar, editorBar, type MenuEntry } from "./editor-bar";
import { type AiStatus, WriteWithAi } from "./editor-ai";
import { conflictPanel } from "./editor-conflict";
import { pickFromMedia, pickManyFromMedia } from "./editor-media-picker";
import { createProseEditor, type ProseEditor } from "./editor-prosemirror";
import { publishPanel, type PublishDraft } from "./editor-publish";
import { KEPT_REVISIONS, revisionsPanel } from "./editor-revisions";
import { type AiProviderId, providerLabel } from "./integrations-types";
import { type Entry, type EntryResponse, type EntryType, parseFields, type PostSection, type RevisionSummary, type ScheduledCopy, sectionName } from "./editor-types";
import { confirmDialog, errorMessage, toast } from "./ui";
import { type MediaItem, pickFiles, uploadFile } from "./upload";

type Mode = "edit" | "revisions" | "conflict" | "publish";

const IMAGE_TYPES = "image/jpeg,image/png,image/webp,image/gif,image/avif";
const STATUS_WORD: Record<Entry["status"], string> = { draft: "Draft", scheduled: "Scheduled", published: "Published" };

function draftFrom(data: EntryResponse): PublishDraft {
  const { entry } = data;
  return {
    title: entry.title,
    excerpt: entry.excerpt,
    preview_title: entry.preview_title,
    preview_description: entry.preview_description,
    seo_title: entry.seo_title,
    seo_description: entry.seo_description,
    cover_media_id: entry.cover_media_id,
    slug: entry.slug,
    tags: data.tags,
    category: data.category,
    section: entry.section,
    sectionChanged: false,
    pinned: entry.pinned === 1,
    fields: parseFields(entry.fields_json),
  };
}

/** What the editor offers beyond writing, known when it opens. */
export interface EditorFeatures {
  /** The AI model in use; null means no Write with AI button or panel at all. */
  ai: AiStatus | null;
  /** The support provider's name while a support link is on; null hides the Support block. */
  supportLabel: string | null;
}

const hasUnpublishedChanges = (entry: Entry): boolean => Boolean(entry.published_at && entry.updated_at > entry.published_at);

/** Sizes a textarea to its text; the height is the one value set from script, as it depends on the text. */
function fitHeight(field: HTMLTextAreaElement): void {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

/** A textarea that grows with its text, for the title and subtitle. */
function growingField(className: string, value: string, attributes: Record<string, string>, onEnter: () => void): HTMLTextAreaElement {
  const field = h("textarea", { class: className, rows: 1, value, ...attributes });
  field.addEventListener("input", () => fitHeight(field));
  // Titles are one paragraph: Enter moves on instead of starting a new line.
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    onEnter();
  });
  requestAnimationFrame(() => fitHeight(field));
  return field;
}

export class EditorSession {
  readonly root: HTMLElement;
  private entry: Entry;
  private draft: PublishDraft;
  private mode: Mode = "edit";
  private readonly type: EntryType;
  private readonly bar: Bar;
  private readonly article: HTMLElement;
  private readonly titleField: HTMLTextAreaElement;
  private readonly subtitleField: HTMLTextAreaElement;
  private readonly prose: ProseEditor;
  private readonly autosave: Autosave;
  private readonly sections: PostSection[];
  private readonly ai: WriteWithAi | null;
  private readonly keydown = (event: KeyboardEvent) => this.onKey(event);
  /** Whether the working copy differs from what visitors see, for "changes not published yet". */
  private unpublishedChanges: boolean;
  /** The schedule's frozen copy; typing here after scheduling marks it as left behind. */
  private scheduledCopy: ScheduledCopy | null;
  /** Revisions on the server, for the count in More options; every save adds one. */
  private revisionCount: number;

  constructor(data: EntryResponse, sections: PostSection[], features: EditorFeatures = { ai: null, supportLabel: null }) {
    this.entry = data.entry;
    this.type = data.entry.type === "page" ? "page" : "post";
    this.draft = draftFrom(data);
    this.sections = sections;
    this.unpublishedChanges = hasUnpublishedChanges(data.entry);
    this.scheduledCopy = data.scheduledCopy ?? null;
    this.revisionCount = data.revisionCount;
    const listPath = this.type === "page" ? "/pages" : "/posts";
    this.bar = editorBar({
      listPath,
      listName: this.type === "page" ? "pages" : "posts",
      onBack: (event) => {
        if (!this.autosave.unsaved) return;
        event.preventDefault();
        void this.autosave.flush().then(() => navigate(listPath));
      },
      onPublish: () => void this.openPublish(),
      menuEntries: () => this.menuEntries(),
    });
    this.titleField = growingField("ed-title", data.entry.title, { placeholder: "Title", id: uid("title") }, () => this.subtitleField.focus());
    this.subtitleField = growingField("ed-subtitle", data.entry.subtitle, { placeholder: "Add a subtitle", "aria-label": "Subtitle" }, () => this.prose.view.focus());
    for (const field of [this.titleField, this.subtitleField]) field.addEventListener("input", () => this.changed());
    const body = h("div", { class: "ed-body" });
    this.article = h(
      "article",
      { class: ["ed-writing", "ed-article"] },
      h("div", { class: "ed-title-wrap" }, h("label", { class: "ed-side-label", for: this.titleField.id }, "Title"), this.titleField),
      this.subtitleField,
      body,
    );
    this.prose = createProseEditor({
      mount: body,
      body: data.entry.body_json,
      label: this.type === "page" ? "Page text" : "Post text",
      sources: {
        fromMedia: () => pickFromMedia(),
        upload: () => this.upload(),
        pickImages: (limit) => pickManyFromMedia({ title: "Choose photos for the gallery", limit, upload: () => this.uploadImages() }),
        supportLabel: () => features.supportLabel,
      },
      onChange: () => this.changed(),
    });
    this.autosave = new Autosave({
      entryId: data.entry.id,
      version: data.entry.version,
      collect: () => this.payload(),
      onState: (state) => this.showSave(state),
      onSaved: () => (this.revisionCount = Math.min(this.revisionCount + 1, KEPT_REVISIONS)),
      onConflict: () => void this.openConflict(),
      onError: (error) => toast(errorMessage(error), "error"),
    });
    this.root = h("div", { class: "ed-root" });
    this.ai = features.ai ? this.writeWithAi(data.entry.id, features.ai) : null;
    document.addEventListener("keydown", this.keydown);
    this.showSave("saved");
    this.showPlace();
    this.setMode("edit");
  }

  // ----- saving -----

  private changed(): void {
    this.draft.title = this.titleField.value;
    this.unpublishedChanges = true;
    this.markEditedSinceScheduled();
    this.autosave.changed();
    this.updateDocumentTitle();
  }

  private markEditedSinceScheduled(): void {
    if (this.scheduledCopy) this.scheduledCopy = { ...this.scheduledCopy, editedSince: true };
  }

  private payload(): Record<string, unknown> {
    const { draft } = this;
    const isPost = this.type === "post";
    return {
      title: this.titleField.value,
      subtitle: this.subtitleField.value,
      body_json: this.prose.body(),
      excerpt: draft.excerpt,
      preview_title: draft.preview_title,
      preview_description: draft.preview_description,
      seo_title: draft.seo_title,
      seo_description: draft.seo_description,
      cover_media_id: draft.cover_media_id,
      slug: draft.slug,
      fields: draft.fields,
      ...(isPost ? { tags: draft.tags, category: draft.category } : {}),
      ...(isPost && draft.sectionChanged ? { section: draft.section } : {}),
      ...(isPost && can("editOthers") ? { pinned: draft.pinned } : {}),
    };
  }

  private showSave(state: SaveState): void {
    const changesWaiting = this.entry.status === "published" && this.unpublishedChanges;
    this.bar.setSave(state, changesWaiting ? "Saved · changes not published yet" : "Saved");
    this.updatePublishButton();
  }

  private showPlace(): void {
    const status = STATUS_WORD[this.entry.status];
    this.bar.setPlace(this.type === "post" ? [`${status} in `, h("strong", {}, sectionName(this.draft.section, this.sections) || "Posts")] : [`${status} page`]);
  }

  private updatePublishButton(): void {
    const hidden = this.mode === "revisions" || this.mode === "conflict";
    const label = this.entry.status === "published" ? "Publish changes" : "Publish";
    this.bar.setPublish(hidden ? null : label, this.autosave.current === "conflict");
  }

  private updateDocumentTitle(): void {
    document.title = `${this.titleField.value.trim() || "Untitled"} · ${session.config?.siteTitle ?? "Admin"}`;
  }

  /** Whether leaving now would lose typing; the router asks before navigating away. */
  leaveWarning(): string | null {
    return this.autosave.unsaved ? "Your latest changes are not saved yet. Leave anyway?" : null;
  }

  // ----- views -----

  private setMode(mode: Mode, content?: HTMLElement): void {
    this.mode = mode;
    this.bar.closeMenu();
    // Write with AI belongs to the writing view; other views close it.
    if (mode !== "edit") this.ai?.close();
    if (mode === "publish" && content) replace(this.root, content);
    else replace(this.root, this.bar.element, mode === "edit" ? [this.article, this.ai?.launcher, this.ai?.panel] : content);
    this.root.classList.toggle("ed-root-publish", mode === "publish");
    this.root.classList.toggle("ed-root-revisions", mode === "revisions");
    this.updatePublishButton();
    if (mode === "edit") {
      this.updateDocumentTitle();
      // The article is out of the page while another view shows, so a field filled then (a restored
      // revision, a reloaded conflict) measured 0 px high. Measure again now it is back.
      fitHeight(this.titleField);
      fitHeight(this.subtitleField);
    }
    window.scrollTo(0, 0);
  }

  focus(): void {
    (this.titleField.value ? this.prose.view : this.titleField).focus();
  }

  private backToEditing = (): void => {
    this.setMode("edit");
    this.prose.view.focus();
  };

  private onKey(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void this.autosave.flush();
      return;
    }
    // A dialog handles its own Escape.
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (this.bar.closeMenu()) return;
    if (this.mode === "publish" || this.mode === "revisions") return this.backToEditing();
    if (this.mode === "edit") this.prose.closePanels();
  }

  /** Picks one file and uploads it into this entry's own folder in Media. */
  private async upload(accept?: string): Promise<MediaItem | null> {
    const [file] = await pickFiles(false, accept);
    if (!file) return null;
    toast(`Uploading ${file.name}…`);
    try {
      return await uploadFile(file, { place: "entry", entry: this.entry.id });
    } catch (error) {
      toast(errorMessage(error), "error");
      return null;
    }
  }

  /** Picks several images and uploads them one after another into this entry's folder; a failed one is skipped. */
  private async uploadImages(): Promise<MediaItem[]> {
    const files = await pickFiles(true, IMAGE_TYPES);
    const uploaded: MediaItem[] = [];
    for (const file of files) {
      toast(`Uploading ${file.name}…`);
      try {
        uploaded.push(await uploadFile(file, { place: "entry", entry: this.entry.id }));
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    }
    return uploaded;
  }

  private menuEntries(): MenuEntry[] {
    const live = this.entry.status === "published";
    const entries: MenuEntry[] = [
      { label: "Preview", run: () => void this.preview() },
      { label: "Revisions", detail: this.revisionCount ? String(this.revisionCount) : undefined, run: () => void this.openRevisions() },
    ];
    if (live) entries.push({ label: "Copy link", run: () => void this.copyLink() });
    if (live || this.entry.status === "scheduled") entries.push({ label: "Unpublish…", separated: true, run: () => void this.unpublish() });
    entries.push({ label: "Move to trash…", danger: true, separated: !live && this.entry.status !== "scheduled", run: () => void this.trash() });
    return entries;
  }

  /**
   * Opens the draft preview (src/admin/preview.ts) in a new tab. The tab opens inside the click so a
   * pop-up blocker lets it through, and gets its address once the latest typing is saved, because the
   * preview draws the saved working copy. When the save fails, the blank tab closes: a preview of
   * the older saved copy would look like the latest text and mislead.
   */
  private async preview(): Promise<void> {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    if (!(await this.autosave.flush())) {
      tab?.close();
      toast("Your latest changes could not be saved, so the preview was not opened.", "error");
      return;
    }
    const url = `${router.base}/preview/${encodeURIComponent(this.entry.id)}`;
    if (tab) tab.location.href = url;
    else toast("The preview could not open. Allow pop-ups for this site and try again.", "error");
  }

  private async copyLink(): Promise<void> {
    const url = new URL(this.entry.public_path, session.config?.siteOrigin ?? location.origin).toString();
    await navigator.clipboard.writeText(url).then(
      () => toast("Link copied."),
      () => toast("The link could not be copied.", "error"),
    );
  }

  // ----- Write with AI -----

  private writeWithAi(entryId: string, status: AiStatus): WriteWithAi {
    return new WriteWithAi({
      entryId,
      providerLabel: status.providerLabel || providerLabel((status.provider ?? "workers-ai") as AiProviderId),
      saveFirst: () => this.autosave.flush(),
      useText: (text) => {
        this.prose.insertText(text);
        this.prose.view.focus();
      },
      useAsTitle: (text) => {
        this.titleField.value = text;
        fitHeight(this.titleField);
        this.changed();
      },
      useAsExcerpt: (text) => {
        this.draft.excerpt = text;
        this.changed();
      },
      onToggle: (open) => this.root.classList.toggle("ed-root-ai", open),
    });
  }

  // ----- revisions -----

  private async openRevisions(): Promise<void> {
    await this.autosave.flush();
    this.setMode(
      "revisions",
      revisionsPanel({
        entryId: this.entry.id,
        kind: this.type,
        current: () => ({ title: this.titleField.value, subtitle: this.subtitleField.value, body: this.prose.body(), version: this.autosave.version }),
        publishedAt: this.entry.published_at,
        onBack: this.backToEditing,
        onRestore: (revision) => this.restore(revision),
      }),
    );
  }

  private async restore(revision: RevisionSummary): Promise<void> {
    if (!(await this.autosave.flush())) throw new ApiError(0, { error: "not_saved", message: "Your latest changes are not saved yet, so the revision was not restored. Try again." });
    await api.post(`/entries/${this.entry.id}/revisions/${revision.id}/restore`, { version: this.autosave.version });
    await this.reload();
    toast("Revision restored. It is not published until you publish.");
    this.backToEditing();
  }

  /** Loads the entry again and puts it in the editor, dropping nothing unsaved (callers flush first). */
  async reload(): Promise<void> {
    this.apply(await api.get<EntryResponse>(`/entries/${this.entry.id}`), false);
  }

  private apply(data: EntryResponse, keepChanges: boolean): void {
    this.entry = data.entry;
    this.scheduledCopy = data.scheduledCopy ?? null;
    this.revisionCount = data.revisionCount;
    if (keepChanges) this.markEditedSinceScheduled();
    this.unpublishedChanges = keepChanges || hasUnpublishedChanges(data.entry);
    if (!keepChanges) {
      this.draft = draftFrom(data);
      this.titleField.value = data.entry.title;
      this.subtitleField.value = data.entry.subtitle;
      this.prose.load(data.entry.body_json);
      fitHeight(this.titleField);
      fitHeight(this.subtitleField);
    }
    this.autosave.resume(data.entry.version, keepChanges);
    if (keepChanges) void this.autosave.flush();
    this.showPlace();
  }

  // ----- conflict -----

  private async openConflict(): Promise<void> {
    try {
      const [theirs, revisions] = await Promise.all([api.get<EntryResponse>(`/entries/${this.entry.id}`), api.get<{ revisions: RevisionSummary[] }>(`/entries/${this.entry.id}/revisions`)]);
      this.setMode(
        "conflict",
        conflictPanel({
          kind: this.type,
          mine: { title: this.titleField.value, subtitle: this.subtitleField.value, body: this.prose.body() },
          theirs: { title: theirs.entry.title, subtitle: theirs.entry.subtitle, body: theirs.entry.body_json },
          theirName: revisions.revisions[0]?.saved_by_name ?? null,
          savedAt: theirs.entry.updated_at,
          onKeepMine: async () => {
            this.apply(theirs, true);
            this.backToEditing();
          },
          onUseTheirs: async () => {
            this.apply(theirs, false);
            this.backToEditing();
          },
        }),
      );
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  // ----- publishing -----

  /** Opens a scheduled post on its schedule, where the list of posts links to. */
  openSchedule(): void {
    if (this.entry.status === "scheduled" || this.scheduledCopy) void this.openPublish();
  }

  private async openPublish(): Promise<void> {
    this.draft.title = this.titleField.value;
    this.setMode(
      "publish",
      publishPanel({
        entry: this.entry,
        draft: this.draft,
        scheduledCopy: this.scheduledCopy,
        changed: () => {
          this.unpublishedChanges = true;
          this.markEditedSinceScheduled();
          this.autosave.changed();
        },
        canPin: can("editOthers"),
        canChangeSection: can("menusTheme"),
        headingCount: this.prose.topHeadingCount(),
        photosOnly: this.type === "post" && onlyPhotos(readBody(this.prose.body())),
        firstPhoto: this.type === "post" ? (photoSources(readBody(this.prose.body()))[0] ?? null) : null,
        sections: this.sections,
        fromMedia: () => pickFromMedia("Choose a cover"),
        upload: () => this.upload(IMAGE_TYPES),
        onClose: () => {
          this.showPlace();
          this.backToEditing();
        },
        publish: (scheduledFor, publishedAt) => this.publish(scheduledFor, publishedAt ?? null),
        cancelSchedule: () => this.cancelSchedule(),
        unpublish: () => void this.unpublish(),
        reload: () => void this.reload().then(() => this.backToEditing()),
      }),
    );
  }

  private async saveFirst(action: string): Promise<void> {
    if (!(await this.autosave.flush())) throw new ApiError(0, { error: "not_saved", message: `Your latest changes are not saved yet, so nothing was ${action}. Try again.` });
  }

  private settle(result: { version: number; status: Entry["status"] }, scheduledFor: string | null): void {
    this.autosave.resume(result.version, false);
    this.entry = { ...this.entry, status: result.status, scheduled_for: result.status === "scheduled" ? scheduledFor : null };
    // A new schedule freezes the copy just saved; any other outcome leaves no scheduled copy.
    if (result.status !== "scheduled") this.scheduledCopy = null;
    else if (scheduledFor) this.scheduledCopy = { savedAt: new Date().toISOString(), editedSince: false };
    if (result.status === "published" && scheduledFor === null) {
      this.entry.published_at = new Date().toISOString();
      this.unpublishedChanges = false;
    }
    if (result.status === "draft") this.entry.published_at = null;
    this.showPlace();
    this.showSave(this.autosave.current);
  }

  private async publish(scheduledFor: string | null, publishedAt: string | null): Promise<void> {
    await this.saveFirst(scheduledFor ? "scheduled" : "published");
    const result = await api.post<{ version: number; status: Entry["status"]; publishedAt: string | null }>(`/entries/${this.entry.id}/publish`, { version: this.autosave.version, scheduledFor, ...(publishedAt ? { publishedAt } : {}) });
    this.settle(result, scheduledFor);
    // A post given another date keeps that date, not the moment it went out.
    if (result.status === "published" && result.publishedAt) this.entry.published_at = result.publishedAt;
    toast(result.status === "scheduled" ? "Scheduled." : "Published. The site updates in a moment.");
  }

  private async cancelSchedule(): Promise<void> {
    await this.saveFirst("changed");
    const result = await api.post<{ version: number; status: Entry["status"] }>(`/entries/${this.entry.id}/unschedule`, { version: this.autosave.version });
    this.settle(result, null);
    toast("Schedule cancelled.");
    this.backToEditing();
  }

  private async unpublish(): Promise<void> {
    const title = this.titleField.value.trim() || "Untitled";
    const host = new URL(session.config?.siteOrigin ?? location.origin).host;
    const where = this.type === "post" ? `the ${sectionName(this.draft.section, this.sections) || "posts"} list, the home page, its tag pages, the feed and the sitemap` : "the menus that link to it, the feed and the sitemap";
    const ok = await confirmDialog({
      title: `Unpublish “${title}”?`,
      text: h(
        "div",
        { class: "ed-dialog-text" },
        h("p", {}, `Its page at ${host}${this.entry.public_path} is removed, and it leaves ${where} in the next site version.`),
        h("p", {}, `The ${this.type} goes back to Drafts with your text, cover and settings kept. Links to it will show the not-found page until you publish it again.`),
      ),
      confirm: "Unpublish",
      danger: true,
    });
    if (!ok) return;
    try {
      await this.saveFirst("unpublished");
      const result = await api.post<{ version: number; status: Entry["status"] }>(`/entries/${this.entry.id}/unpublish`, { version: this.autosave.version });
      this.settle(result, null);
      toast("Unpublished. It is back in Drafts.");
      if (this.mode === "publish") this.backToEditing();
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  private async trash(): Promise<void> {
    const title = this.titleField.value.trim() || "Untitled";
    const ok = await confirmDialog({ title: `Move “${title}” to trash?`, text: `The ${this.type} leaves ${this.type === "page" ? "Pages" : "Posts"} and its address is freed.`, confirm: "Move to trash", danger: true });
    if (!ok) return;
    try {
      await api.delete(`/entries/${this.entry.id}`);
      this.autosave.dispose();
      this.autosave.resume(this.autosave.version, false);
      toast("Moved to trash.");
      await navigate(this.type === "page" ? "/pages" : "/posts");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  dispose(): void {
    document.removeEventListener("keydown", this.keydown);
    this.autosave.dispose();
    this.prose.destroy();
  }
}
