// One open entry in the editor: the writing column, autosave, and the Revisions, compare and Publish
// views that take its place. The screen module (screens/editor.ts) loads the entry and hands it here.

import { onlyPhotos, photoSources, readBody } from "../../../src/content/body";
import { api, ApiError } from "../api";
import { h, replace, uid } from "../dom";
import { hasAdminHistory, navigateFromHere, router, screenGuard } from "../router";
import { can, session } from "../session";
import { Autosave, type SaveState } from "./editor-autosave";
import { type Bar, editorBar, type MenuEntry } from "./editor-bar";
import { type AiStatus, WriteWithAi } from "./editor-ai";
import { conflictPanel } from "./editor-conflict";
import { pickFromMedia, pickManyFromMedia } from "./editor-media-picker";
import { createProseEditor, type ProseEditor } from "./editor-prosemirror";
import { refreshRail } from "../shell";
import { stillLinked } from "./format";
import { isTooLate } from "./editor-schedule";
import { endStep, hasTypedAddress, publishPanel, type PublishDraft } from "./editor-publish";
import { KEPT_REVISIONS, revisionsPanel } from "./editor-revisions";
import { type AiProviderId, providerLabel } from "./integrations-types";
import { type Entry, type EntryResponse, type EntryType, parseFields, type PostSection, type RevisionSummary, type FrozenCopy, sectionName } from "./editor-types";
import { confirmDialog, errorMessage, publishedMessage, toast } from "./ui";
import { isUploadingHere, type MediaItem, pickFiles, uploadFile, uploadsReady } from "./upload";

type Mode = "edit" | "revisions" | "conflict" | "publish";

const STILL_ON_ITS_WAY = "The last change is still on its way. Try again in a moment.";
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

/** What a publish, schedule, cancelled schedule or unpublish answers (src/api/publish.ts, answer). */
interface StepResult {
  version: number;
  /** Whether visitors have the change already. */
  live: boolean;
  status: Entry["status"];
  publishedAt: string | null;
  scheduledFor: string | null;
  liveCopy?: FrozenCopy | null;
  scheduledCopy?: FrozenCopy | null;
}

function fitHeight(field: HTMLTextAreaElement): void {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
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
  private ai: WriteWithAi | null;
  private readonly fieldSizes: ResizeObserver;
  private features: EditorFeatures;

  setFeatures(sections: PostSection[], features: EditorFeatures): void {
    this.sections.splice(0, this.sections.length, ...sections);
    this.features = features;
    if (features.ai && !this.ai) {
      this.ai = this.writeWithAi(this.entry.id, features.ai);
      if (this.mode === "edit") this.root.append(this.ai.launcher, this.ai.panel);
    }
    this.showPlace();
  }
  private readonly keydown = (event: KeyboardEvent) => this.onKey(event);
  /** Whether the working copy differs from what visitors see, for the private save status. */
  private unpublishedChanges: boolean;
  /** The schedule's frozen copy; typing here after scheduling marks it as left behind. */
  private scheduledCopy: FrozenCopy | null;
  private liveCopy: FrozenCopy | null;
  /** Revisions on the server, for the count in More options; every save adds one. */
  private revisionCount: number;
  /** The person went to another screen. What was still on its way here must not touch that one. */
  private isLeft = false;

  constructor(data: EntryResponse, sections: PostSection[], features: EditorFeatures = { ai: null, supportLabel: null }) {
    this.features = features;
    this.entry = data.entry;
    this.type = data.entry.type === "page" ? "page" : "post";
    this.draft = draftFrom(data);
    this.sections = sections;
    this.liveCopy = data.liveCopy ?? null;
    this.unpublishedChanges = this.liveCopy?.editedSince === true;
    this.scheduledCopy = data.scheduledCopy ?? null;
    this.revisionCount = data.revisionCount;
    this.bar = editorBar({
      onBack: () => void this.leaveEditor(),
      onPublish: () => void this.openPublish(),
      menuEntries: () => this.menuEntries(),
    });
    this.titleField = growingField("ed-title", data.entry.title, { placeholder: "Title", id: uid("title") }, () => this.subtitleField.focus());
    this.subtitleField = growingField("ed-subtitle", data.entry.subtitle, { placeholder: "Add a subtitle", "aria-label": "Subtitle" }, () => this.prose.view.focus());
    for (const field of [this.titleField, this.subtitleField]) field.addEventListener("input", () => this.changed());
    const body = h("div", { class: "ed-body" });
    this.article = h(
      "main",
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
        pickImages: (limit) => pickManyFromMedia({ title: "Choose photos for the gallery", limit, upload: (isWanted, onPicked) => this.uploadImages(isWanted, onPicked) }),
        supportLabel: () => this.features.supportLabel,
        uploadImage: async (file) => {
          try { return await uploadFile(file, { place: "entry", entry: this.entry.id }, { isWanted: this.wantedHere(() => true) }); }
          catch (error) { toast(errorMessage(error), "error"); return null; }
        },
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
    // Refit wrapped titles when the column changes width, including when the AI drawer opens.
    let width = 0;
    this.fieldSizes = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width || width === entry.contentRect.width) return;
      width = entry.contentRect.width;
      // Change heights outside observer delivery so WebKit can finish measuring the column.
      requestAnimationFrame(() => {
        if (!this.article.isConnected) return;
        fitHeight(this.titleField);
        fitHeight(this.subtitleField);
      });
    });
    this.fieldSizes.observe(this.article);
    this.ai = features.ai ? this.writeWithAi(data.entry.id, features.ai) : null;
    document.addEventListener("keydown", this.keydown);
    this.showSave("saved");
    this.showPlace();
    this.setMode("edit");
  }

  private leaving = false;

  private async leaveEditor(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    const here = screenGuard();
    const mode = this.mode;
    try {
      if (!(await uploadsReady()) || !here() || !(await this.autosave.flush())) return;
      if (!here() || mode !== this.mode || !session.me) return;
      if (hasAdminHistory()) return history.back();
      // Edit on the public site opens a new document. Only return to the same site's source article.
      if (document.referrer && new URL(location.href).searchParams.get("view") === "site") {
        const source = new URL(document.referrer);
        if (source.origin === location.origin && source.pathname === this.address()) return location.replace(source.href);
      }
      await navigateFromHere()(this.type === "page" ? "/pages" : "/posts", { replace: true });
    } finally {
      this.leaving = false;
    }
  }

  // ----- saving -----

  private changed(): void {
    this.draft.title = this.titleField.value;
    this.unpublishedChanges = true;
    this.markEditedSinceScheduled();
    this.autosave.changed();
    this.updateDocumentTitle();
    // A picture can arrive while the Publish step shows.
    if (this.mode === "publish") this.refreshPublish();
  }

  private markEditedSinceScheduled(): void {
    if (!this.scheduledCopy || this.scheduledCopy.editedSince) return;
    this.scheduledCopy = { ...this.scheduledCopy, editedSince: true };
    // The schedule card is on the page while a field beside it changes.
    if (this.mode === "publish") this.refreshPublish();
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
    const label = this.scheduledCopy?.editedSince ? "Saved · scheduled copy unchanged"
      : changesWaiting ? "Saved privately" : "Saved";
    this.bar.setSave(state, label);
    this.updatePublishButton();
  }

  private showPlace(): void {
    const status = STATUS_WORD[this.entry.status];
    this.bar.setPlace(this.type === "post" ? [`${status} in `, h("strong", {}, sectionName(this.draft.section, this.sections) || "Posts")] : [`${status} page`]);
  }

  private updatePublishButton(): void {
    const hidden = this.mode === "revisions" || this.mode === "conflict";
    const label = this.entry.scheduled_for ? "Manage schedule" : this.entry.status === "published" ? "Review changes" : "Publish";
    this.bar.setPublish(hidden ? null : label, this.autosave.current === "conflict");
  }

  private updateDocumentTitle(): void {
    document.title = `${this.titleField.value.trim() || "Untitled"} · ${session.config?.siteTitle ?? "Admin"}`;
  }

  /** Whether leaving now would lose typing; the router asks before navigating away. */
  leaveWarning(): string | null {
    return this.autosave.unsaved || isUploadingHere() ? "Your latest changes are not saved yet. Leave anyway?" : null;
  }

  /** Whether a question for Write with AI, or an address typed for the Publish step, is still unsent. Each is out of the page while the other view shows. */
  holdsUnsent(): boolean {
    return (this.ai?.hasQuestion ?? false) || hasTypedAddress(this.draft);
  }

  // ----- views -----

  /** The entry is being read again and replaces what the editor holds, so nothing can be written meanwhile. */
  private isReplacing = false;

  private setMode(mode: Mode, content?: HTMLElement): void {
    // The tab's title and the scroll position are another screen's by then.
    if (this.isLeft || this.isReplacing) return;
    this.publishClosed();
    this.mode = mode;
    this.bar.closeMenu();
    // Write with AI belongs to the writing view; other views close it.
    if (mode !== "edit") this.ai?.close();
    // The editor fills the window without the shell, so each of its views brings the page's main landmark itself.
    if (mode === "publish" && content) replace(this.root, h("main", {}, content));
    else replace(this.root, this.bar.element, mode === "edit" ? [this.article, this.ai?.launcher, this.ai?.panel] : content && h("main", {}, content));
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
    if (!this.isLeft && !this.isReplacing) this.prose.view.focus();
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

  /** Whether a file is wanted still: not once another copy of the text, such as an earlier revision, took the place of the one it was for. */
  private wantedHere(isWanted: () => boolean = () => true): () => boolean {
    const draft = this.draft;
    return () => this.draft === draft && isWanted();
  }

  /** Picks one file and uploads it into this entry's own folder in Media. */
  private async upload(accept?: string, isWanted?: () => boolean): Promise<MediaItem | null> {
    const isWantedHere = this.wantedHere(isWanted);
    const [file] = await pickFiles(false, accept);
    if (!file || !isWantedHere()) return null;
    toast(`Uploading ${file.name}…`);
    try {
      const media = await uploadFile(file, { place: "entry", entry: this.entry.id }, { isWanted: isWantedHere });
      void refreshRail();
      return isWantedHere() ? media : null;
    } catch (error) {
      toast(errorMessage(error), "error");
      return null;
    }
  }

  /** Picks several images and uploads them one after another into this entry's folder; a failed one is skipped. */
  private async uploadImages(isWanted: () => boolean, onPicked: () => void): Promise<MediaItem[]> {
    const isWantedHere = this.wantedHere(isWanted);
    const files = await pickFiles(true, IMAGE_TYPES);
    if (files.length) onPicked();
    const openedOn = router.opened;
    const uploaded: MediaItem[] = [];
    for (const file of files) {
      if (!isWantedHere()) break;
      toast(`Uploading ${file.name}…`);
      try {
        uploaded.push(await uploadFile(file, { place: "entry", entry: this.entry.id }, { openedOn, isWanted: isWantedHere }));
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    }
    if (uploaded.length) void refreshRail();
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
    // Only a draft goes to the trash: the server refuses anything else until it is unpublished.
    else entries.push({ label: "Move to trash…", danger: true, separated: true, run: () => void this.trash() });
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

  /** Where visitors reach it; one that is not live gets the address it has now, which may be newer than the entry read at the start. */
  private address(): string {
    return this.liveCopy?.path ?? (this.draft.slug ? `/${this.draft.slug}` : this.entry.public_path);
  }

  private async copyLink(): Promise<void> {
    const url = new URL(this.address(), session.config?.siteOrigin ?? location.origin).toString();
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
    const [mode, opened, isKept] = [this.mode, this.publishOpened, session.keptToCopy];
    await this.autosave.flush();
    // Another view was opened during a slow save, and stays. So does the one the person kept to copy from meanwhile.
    if (this.mode !== mode || this.publishOpened !== opened || session.keptToCopy !== isKept) return;
    this.setMode(
      "revisions",
      revisionsPanel({
        entryId: this.entry.id,
        kind: this.type,
        current: () => ({ title: this.titleField.value, subtitle: this.subtitleField.value, body: this.prose.body(), version: this.autosave.version }),
        publishedCopyAt: this.liveCopy?.savedAt ?? null,
        onBack: this.backToEditing,
        onRestore: (revision) => this.oneStep(() => this.restore(revision)),
      }),
    );
  }

  private async restore(revision: RevisionSummary): Promise<void> {
    await this.replacing(async () => {
      if (!(await this.autosave.flush())) throw new ApiError(0, { error: "not_saved", message: "Your latest changes are not saved yet, so the revision was not restored. Try again." });
      await this.reload((version) => api.post(`/entries/${this.entry.id}/revisions/${revision.id}/restore`, { version }));
    });
    toast("Revision restored. It is not published until you publish.");
    if (!session.keptToCopy) this.backToEditing();
  }

  /** Keeps the view that is open until `step`, the save before it included, has replaced what the editor holds. */
  private async replacing(step: () => Promise<void>): Promise<void> {
    this.isReplacing = true;
    try {
      await step();
    } finally {
      this.isReplacing = false;
    }
  }

  /** After a cancel that came too late. What was changed in the Publish step meanwhile is saved first, or shown as a conflict. */
  private async keepPublished(opened: number, address: Promise<boolean>): Promise<void> {
    await this.allIn(opened, address, "changed");
    await this.replacing(async () => {
      await this.saveFirst("changed");
      await this.reload();
    });
    this.closePublish(opened);
  }

  /**
   * Loads the entry again, after `change` on the server, and puts it in the editor; callers flush first. Nothing is saved
   * until then: a picture that arrives meanwhile is for the text that goes, and saving it would undo the change.
   */
  async reload(change: (version: number) => Promise<unknown> = () => Promise.resolve()): Promise<void> {
    await this.autosave.during(async (version) => {
      await change(version);
      const data = await api.get<EntryResponse>(`/entries/${this.entry.id}`);
      // On a page kept for copying the person may have typed since.
      if (this.isLeft || session.keptToCopy) return { version };
      this.apply(data, false);
      return { version: data.entry.version };
    });
  }

  private apply(data: EntryResponse, keepChanges: boolean): void {
    this.entry = data.entry;
    this.liveCopy = data.liveCopy ?? null;
    this.scheduledCopy = data.scheduledCopy ?? null;
    this.revisionCount = data.revisionCount;
    if (keepChanges) this.markEditedSinceScheduled();
    this.unpublishedChanges = keepChanges || this.liveCopy?.editedSince === true;
    if (!keepChanges) {
      endStep(this.draft);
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
      // The view the person kept to copy from stays, with what was typed there.
      if (session.keptToCopy) return;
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

  /** Opens the explicit Manage schedule shortcut. */
  openSchedule(): void {
    if (this.entry.scheduled_for) void this.openPublish();
  }

  /** Ends the wait of a publish whose step is closed. */
  private publishClosed: () => void = () => undefined;
  private whenClosed: Promise<false> = Promise.resolve(false);
  /** Shows what the open Publish step takes from the text: the Format it picks and the first photo. */
  private refreshPublish: () => void = () => undefined;
  /** Counts the times the Publish step was opened. */
  private publishOpened = 0;

  private async openPublish(): Promise<void> {
    // The step shows what the entry is now, which the change on its way is about to replace.
    if (this.stepping) return toast(STILL_ON_ITS_WAY, "error");
    const opened = ++this.publishOpened;
    this.draft.title = this.titleField.value;
    this.setMode(
      "publish",
      publishPanel({
        entry: this.entry,
        address: this.address(),
        draft: this.draft,
        scheduledCopy: () => this.scheduledCopy,
        changed: () => {
          this.unpublishedChanges = true;
          this.markEditedSinceScheduled();
          this.autosave.changed();
        },
        canPin: can("editOthers"),
        canChangeSection: can("menusTheme"),
        headingCount: this.prose.topHeadingCount(),
        photosOnly: () => this.type === "post" && onlyPhotos(readBody(this.prose.body())),
        firstPhoto: () => (this.type === "post" ? (photoSources(readBody(this.prose.body()))[0] ?? null) : null),
        whenBodyChanges: (refresh) => (this.refreshPublish = refresh),
        sections: this.sections,
        fromMedia: () => pickFromMedia("Choose a cover"),
        upload: (isWanted) => this.upload(IMAGE_TYPES, isWanted),
        onExit: () => void this.leaveEditor(),
        onClose: () => {
          this.showPlace();
          this.backToEditing();
        },
        onDone: () => {
          this.showPlace();
          this.closePublish(opened);
        },
        publish: (scheduledFor, publishedAt, address, afterwards) =>
          this.oneStep(async () => {
            await this.publish(opened, scheduledFor, publishedAt, address);
            await afterwards();
          }),
        cancelSchedule: () => this.oneStep(() => this.cancelSchedule()),
        unpublish: () => void this.unpublish(),
        reload: (address) => this.oneStep(() => this.keepPublished(opened, address)),
      }),
    );
    this.whenClosed = new Promise((resolve) => (this.publishClosed = () => resolve(false)));
  }

  /**
   * Back to the text once a step is done, but only from the Publish step it was started in: another view may be open by
   * then. One kept for copying stays, with what was typed there since.
   */
  private closePublish(opened: number): void {
    if (!session.keptToCopy && this.mode === "publish" && this.publishOpened === opened) this.backToEditing();
  }

  /** A change of the whole entry is on its way: a publish, schedule, unpublish or restore, or its way to the trash. */
  private stepping = false;

  /**
   * Refuses a second step while one is on its way: it would wait for the first one, and then publish text
   * typed after its button was pressed.
   */
  private async oneStep(step: () => Promise<unknown>): Promise<void> {
    if (this.stepping) throw new ApiError(0, { error: "busy", message: STILL_ON_ITS_WAY });
    this.stepping = true;
    try {
      await step();
    } finally {
      this.stepping = false;
    }
  }

  private async saveFirst(action: string): Promise<void> {
    if (!(await this.autosave.flush())) throw new ApiError(0, { error: "not_saved", message: `Your latest changes are not saved yet, so nothing was ${action}. Try again.` });
  }

  /** Takes over what the server says the entry is after `step`. A live post keeps its status while changes to it are scheduled. */
  private settle(result: StepResult, step: "publish" | "schedule" | "unschedule" | "unpublish"): void {
    // Text typed during the request is newer than the copy it published or froze.
    const editedSince = this.autosave.unsaved;
    this.entry = { ...this.entry, status: result.status, scheduled_for: result.scheduledFor };
    this.liveCopy = result.liveCopy ?? null;
    this.unpublishedChanges = editedSince || this.liveCopy?.editedSince === true;
    this.scheduledCopy = result.scheduledCopy ? { ...result.scheduledCopy, editedSince: result.scheduledCopy.editedSince || editedSince } : null;
    // From the server at every step: a post given another date keeps that date, and one that waited for its first
    // time may have gone live since it was opened.
    this.entry.published_at = result.status === "published" ? result.publishedAt : null;
    this.showPlace();
    this.showSave(this.autosave.current);
    void refreshRail();
  }

  /** Back in the text, the person may have half a sentence there by the time everything is in, and saving takes it along. */
  private stillOpen(opened: number, action: string): void {
    if (this.isLeft || this.mode !== "publish" || this.publishOpened !== opened) throw new ApiError(0, { error: "closed", message: `You closed the Publish step before everything was saved, so nothing was ${action}.` });
  }

  /**
   * Waits for what is still on its way into the entry: pictures, and the check of an address typed just now. Both are
   * watched from the start, as an upload that fails during the check would be missed after it.
   */
  private async allIn(opened: number, address: Promise<boolean>, action: string): Promise<void> {
    const ready = await Promise.race([Promise.all([uploadsReady(), address]), this.whenClosed]);
    this.stillOpen(opened, action);
    const [hasPictures, hasAddress] = ready || [false, false];
    if (!hasPictures) throw new ApiError(0, { error: "not_uploaded", message: `A picture did not get into the ${this.type}, so nothing was ${action}. Try again.` });
    if (!hasAddress) throw new ApiError(0, { error: "address", message: `The address you typed cannot be used, so nothing was ${action}. Change it under Search and sharing.` });
  }

  /** `opened` is the opening of the Publish step whose button was pressed. */
  private async publish(opened: number, scheduledFor: string | null, publishedAt: string | null, address: Promise<boolean>): Promise<void> {
    const action = scheduledFor ? "scheduled" : "published";
    await this.allIn(opened, address, action);
    await this.saveFirst(action);
    this.stillOpen(opened, action);
    const result = await this.autosave.during((version) => api.post<StepResult>(`/entries/${this.entry.id}/publish`, { version, scheduledFor, ...(publishedAt ? { publishedAt } : {}) }));
    // The server schedules a post given a date in the future.
    const updated = this.entry.status === "published" && !result.scheduledFor && result.live;
    this.settle(result, result.scheduledFor ? "schedule" : "publish");
    toast(result.scheduledFor ? "Scheduled." : updated ? "Changes are live." : publishedMessage(result.live));
  }

  private async cancelSchedule(): Promise<void> {
    const opened = this.publishOpened;
    await this.saveFirst("changed");
    const result = await this.autosave.during((version) => api.post<StepResult>(`/entries/${this.entry.id}/unschedule`, { version })).catch((error: unknown) => {
      // What is live now came with the refusal: Unpublish and Copy link name its address, which can be a new one.
      if (isTooLate(error)) this.settle((error as ApiError).body as unknown as StepResult, "unschedule");
      throw error;
    });
    this.settle(result, "unschedule");
    toast("Schedule cancelled.");
    this.closePublish(opened);
  }

  private async unpublish(): Promise<void> {
    const title = this.titleField.value.trim() || "Untitled";
    const host = new URL(session.config?.siteOrigin ?? location.origin).host;
    const where = this.type === "post" ? `the ${sectionName(this.liveCopy ? this.liveCopy.section : this.draft.section, this.sections) || "posts"} list, the home page, its tag pages, the feed and the sitemap` : "the sitemap";
    const ok = await confirmDialog({
      title: `Unpublish “${title}”?`,
      // Only scheduled: there is no page to take down.
      text: this.entry.status === "scheduled" ? `It is not on the site yet, so this only cancels its schedule. The ${this.type} goes back to Drafts with your text, cover and settings kept.` : h(
        "div",
        { class: "ed-dialog-text" },
        h("p", {}, `Its page at ${host}${this.address()} is removed, and it leaves ${where} in the next site version.${this.type === "page" ? " Menu links to it stay until you remove them." : ""}`),
        h("p", {}, `The ${this.type} goes back to Drafts with your text, cover and settings kept. Links to it will show the not-found page until you publish it again.`),
      ),
      confirm: "Unpublish",
      danger: true,
    });
    if (!ok) return;
    const opened = this.publishOpened;
    let linkedFrom: string[] = [];
    let pending = false;
    try {
      await this.oneStep(async () => {
        await this.saveFirst("unpublished");
        const result = await this.autosave.during((version) => api.post<StepResult & { linkedFrom: string[]; job: string | null }>(`/entries/${this.entry.id}/unpublish`, { version }));
        linkedFrom = result.linkedFrom;
        pending = !!result.job && !result.live;
        this.settle(result, "unpublish");
      });
      toast(`${pending ? "Back in Drafts. Removal from the site is pending." : "Unpublished. It is back in Drafts."}${stillLinked(linkedFrom)}`);
      this.closePublish(opened);
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  private async trash(): Promise<void> {
    const title = this.titleField.value.trim() || "Untitled";
    const ok = await confirmDialog({ title: `Move “${title}” to trash?`, text: `The ${this.type} leaves ${this.type === "page" ? "Pages" : "Posts"}. If it was ever published, its address stays taken until older site versions are gone.`, confirm: "Move to trash", danger: true });
    if (!ok) return;
    const go = navigateFromHere();
    try {
      await this.oneStep(() => api.delete(`/entries/${this.entry.id}`));
      this.autosave.dispose();
      this.autosave.resume(this.autosave.version, false);
      toast("Moved to trash.");
      void refreshRail();
      await go(this.type === "page" ? "/pages" : "/posts", { leave: true });
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }

  dispose(): void {
    this.isLeft = true;
    this.publishClosed();
    document.removeEventListener("keydown", this.keydown);
    this.autosave.dispose();
    this.fieldSizes.disconnect();
    this.prose.destroy();
  }
}
