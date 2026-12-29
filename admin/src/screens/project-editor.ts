// The project form (ProjectEditor and ProjectEditorPortfolio mockups). Changes save on their own a moment after typing stops,
// like the post editor; Publish puts the saved working copy on the site. /projects/new makes a
// draft project first and then shows its form at its own address.

import { placeholderSlug } from "../../../src/lib/paths";
import { api, ApiError } from "../api";
import { ago } from "../components/format";
import { whileLoading } from "../components/lists-loading";
import { pickManyFromMedia } from "../components/editor-media-picker";
import { tagNames } from "../components/editor-publish-fields";
import { backLink, basicsPanel, detailsPanel, type FormActions, linksPanel, photosPanel, placePanel, previewAside, previewCard, hasUnsavedLink, type ProjectDraft, projectSkeleton, savableLinks, slugFromName } from "../components/lists-project-form";
import { loadAllProjects, moveAmong, orderSettled, projectFields, type ProjectRow, saveOrder } from "../components/lists-projects";
import { whileLocked } from "../components/settings-rows";
import { busy, button, errorMessage, linkButton, notice, pageHead, publishedMessage, toast } from "../components/ui";
import { isUploadingHere, pickFiles, uploadFile, uploadsReady } from "../components/upload";
import type { MediaItem } from "../components/upload";
import { h, replace } from "../dom";
import { workChanged } from "../idle";
import { navigate, navigateFromHere, type Navigate, router, type Screen, type ScreenContext } from "../router";
import { can, session } from "../session";
import { refreshRail } from "../shell";

const AUTOSAVE_DELAY_MS = 800;
const SAVED_LABEL_REFRESH_MS = 30_000;
const ICON_TYPES = "image/png,image/jpeg,image/webp";
/** What a project's photos may be, as the post editor's galleries take. */
const PHOTO_TYPES = "image/jpeg,image/png,image/webp,image/gif,image/avif";
const STATUS_LABEL: Record<string, string> = { draft: "Draft", scheduled: "Scheduled", published: "Published" };

interface ProjectEntry {
  id: string;
  title: string;
  slug: string;
  status: "draft" | "scheduled" | "published";
  version: number;
  fields_json: string;
  updated_at: string;
}

/** A notice carried across the reload that follows a stale save. */
let carriedNotice: string | null = null;
/** Read by leaveWarning, which the router asks before leaving the screen. */
let hasUnsavedWork: () => boolean = () => false;
/** The links of the open project, for holdsUnsent. */
let openLinks: () => ProjectDraft["fields"]["links"] = () => [];

async function createProject(): Promise<void> {
  const go = navigateFromHere();
  const { id } = await api.post<{ id: string }>("/entries", { type: "project" });
  await refreshRail();
  await go(`/projects/${id}`, { replace: true });
}

async function loadSections(): Promise<{ name: string | null; path: string | null }> {
  const data = await api.get<{ sections: { path: string; name: string; type: string }[] }>("/appearance");
  const section = data.sections.find((candidate) => candidate.type === "project");
  return { name: section?.name ?? null, path: section?.path ?? null };
}

async function iconAddress(mediaId: string | null): Promise<string | null> {
  if (!mediaId) return null;
  return api
    .get<{ media: MediaItem }>(`/media/${mediaId}`)
    .then((data) => data.media.url)
    .catch(() => null);
}

/** The list leaves a project out until its first save. Its place is then the last one, so the form shows that. */
const withProject = (all: ProjectRow[], entry: ProjectEntry): ProjectRow[] => (all.some((row) => row.id === entry.id) ? all : [...all, { ...entry, live_path: "", icon_url: null }]);

/** Everything the form needs: the entry, the full ordered list, the section and the icon. */
async function loadDraft(id: string): Promise<{ entry: ProjectEntry; draft: ProjectDraft }> {
  await orderSettled();
  const [{ entry, tags }, all, section] = await Promise.all([api.get<{ entry: ProjectEntry; tags: string[] }>(`/entries/${encodeURIComponent(id)}`), loadAllProjects(), loadSections()]);
  const fields = projectFields(entry.fields_json);
  const iconUrl = await iconAddress(fields.iconMediaId);
  const draft: ProjectDraft = { id, title: entry.title, slug: entry.slug, fields, tags, iconUrl, all: withProject(all, entry), sectionName: section.name, sectionPath: section.path };
  return { entry, draft };
}

/** Kinds used on other projects, most used first, for the Kind field. */
const projectKinds = (): Promise<string[]> =>
  api
    .get<{ kinds: string[] }>("/project-kinds")
    .then((data) => data.kinds)
    .catch(() => []);

/** Uploads photos picked from the computer into media/projects/, saying which one failed. */
async function uploadPhotos(isWanted: () => boolean, onPicked: () => void): Promise<MediaItem[]> {
  const uploaded: MediaItem[] = [];
  const files = await pickFiles(true, PHOTO_TYPES);
  if (files.length) onPicked();
  const openedOn = router.opened;
  for (const file of files) {
    if (!isWanted()) break;
    toast(`Uploading ${file.name}…`);
    try {
      uploaded.push(await uploadFile(file, { place: "projects" }, { openedOn, isWanted }));
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }
  if (uploaded.length) void refreshRail();
  return uploaded;
}

class ProjectForm {
  private timer = 0;
  private inFlight: Promise<void> | null = null;
  /** A publish on its way: it gives the project a new version, so a save waits for it. */
  private publishing: Promise<void> | null = null;
  /** An icon on its way to Media; false when it did not get there. Publishing waits for it: the form is drawn again after that, and this one saves no more. */
  private uploading: Promise<boolean> | null = null;
  private readonly body = h("div", { class: "pe-body" });
  private dirty = false;
  private failed: string | null = null;
  /** Someone else's newer version takes this form's place. */
  private isReplaced = false;
  private savedAt: string;
  private readonly statusLine = h("p", { class: "pe-status", role: "status" });
  private readonly title = h("h1", { class: "page-title" });
  private readonly preview = h("div");
  private refreshAddress = () => {};
  private refreshPosition = () => {};
  /** Never-published projects take their address from the name, as WordPress does for drafts. */
  private slugFollowsName: boolean;

  constructor(
    private entry: ProjectEntry,
    private readonly draft: ProjectDraft,
    private readonly isCurrent: () => boolean,
  ) {
    this.savedAt = entry.updated_at;
    this.slugFollowsName = entry.status === "draft" && (entry.slug === placeholderSlug(entry.id) || entry.slug === slugFromName(entry.title));
  }

  isUnsaved = (): boolean => this.dirty || this.inFlight !== null;

  render(context: ScreenContext, carried: string | null): HTMLElement[] {
    const refreshTimer = window.setInterval(() => this.drawStatus(), SAVED_LABEL_REFRESH_MS);
    context.onLeave(() => window.clearInterval(refreshTimer));
    const actions: FormActions = { changed: () => this.changed(), changeIcon: (control) => this.changeIcon(control), removeIcon: () => this.removeIcon(), move: (step) => this.move(step) };
    const place = placePanel(this.draft, actions);
    this.refreshAddress = place.refreshAddress;
    this.refreshPosition = place.refreshPosition;
    this.drawTitle();
    this.drawStatus();
    this.drawPreview();
    this.body.append(
      h(
        "div",
        { class: "pe-main" },
        basicsPanel(this.draft, actions, () => this.nameChanged()),
        detailsPanel(this.draft, actions, projectKinds(), tagNames()),
        photosPanel(this.draft, actions, { pickImages: (limit) => pickManyFromMedia({ title: "Choose photos for the project", limit, upload: uploadPhotos }) }),
        linksPanel(this.draft, actions),
        place.element,
      ),
      previewAside(this.draft, this.preview),
    );
    return [
      backLink(),
      carried ? notice(carried, "warn") : null,
      h("header", { class: "page-head" }, this.title, h("span", { class: "page-actions" }, this.publishingActions())),
      this.statusLine,
      this.body,
    ].filter((part): part is HTMLElement => Boolean(part));
  }

  /** Unpublish sits in the page editor's menu, behind "Write the page", as it does for posts and pages. */
  private publishingActions(): HTMLElement[] {
    const published = this.entry.status === "published";
    const publish: HTMLButtonElement = button(published ? "Publish changes" : "Publish", () => void this.publish(publish));
    return [
      linkButton("Cancel", "/projects", { kind: "btn2" }),
      publish,
    ];
  }

  private drawTitle(): void {
    this.title.textContent = this.draft.title || "New project";
    if (this.title.isConnected) document.title = document.title.replace(/^[^·]*·/, `${this.title.textContent} ·`);
  }

  private drawStatus(): void {
    const state = this.failed ? `Not saved: ${this.failed}` : this.isUnsaved() ? "Saving…" : `saved ${ago(this.savedAt)}`;
    this.statusLine.textContent = `${STATUS_LABEL[this.entry.status] ?? this.entry.status} · ${state}`;
  }

  private drawPreview(): void {
    replace(this.preview, previewCard(this.draft));
  }

  private nameChanged(): void {
    this.drawTitle();
    const slug = slugFromName(this.draft.title);
    if (this.slugFollowsName && slug) {
      this.draft.slug = slug;
      this.refreshAddress();
    }
  }

  private changed(): void {
    workChanged();
    this.dirty = true;
    this.failed = null;
    this.drawStatus();
    this.drawPreview();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), AUTOSAVE_DELAY_MS);
  }

  /** Saves the draft; a change made while a save is running is saved right after it. */
  private async save(): Promise<void> {
    if (this.publishing) await this.publishing;
    if (this.inFlight) {
      await this.inFlight;
      if (this.dirty) return this.save();
      return;
    }
    window.clearTimeout(this.timer);
    this.dirty = false;
    this.inFlight = this.put().finally(() => {
      this.inFlight = null;
      this.drawStatus();
    });
    return this.inFlight;
  }

  private async put(retriedSlug = false): Promise<void> {
    const body = { version: this.entry.version, title: this.draft.title, slug: this.draft.slug, tags: this.draft.tags, fields: { ...this.draft.fields, links: savableLinks(this.draft.fields.links) } };
    try {
      const saved = await api.put<{ version: number; updatedAt: string }>(`/entries/${encodeURIComponent(this.draft.id)}`, body);
      this.entry = { ...this.entry, version: saved.version, slug: this.draft.slug };
      this.savedAt = saved.updatedAt;
      this.failed = null;
    } catch (error) {
      await this.saveFailed(error, retriedSlug);
    }
  }

  /**
   * Someone else saved a newer version, which the form is to show. Not with the session over: this form is what
   * the person stayed to copy. Nor once they went to another screen, which may hold unsaved work of its own.
   */
  private mustLoadNewer(error: unknown): boolean {
    return error instanceof ApiError && error.status === 409 && error.body.code === "stale_version" && session.me !== null && this.isCurrent();
  }

  private async saveFailed(error: unknown, retriedSlug: boolean): Promise<void> {
    if (this.mustLoadNewer(error)) return this.reloadAfterConflict();
    // Another entry holds this address: take the free one the server suggests, once.
    const suggestion = error instanceof ApiError && error.field === "slug" && typeof error.body.suggestion === "string" ? error.body.suggestion : null;
    if (suggestion && !retriedSlug) {
      this.draft.slug = suggestion;
      this.refreshAddress();
      return this.put(true);
    }
    this.dirty = true;
    this.failed = errorMessage(error);
    toast(this.failed, "error");
  }

  private async reloadAfterConflict(): Promise<void> {
    this.isReplaced = true;
    window.clearTimeout(this.timer);
    this.dirty = false;
    carriedNotice = "Someone saved a newer version of this project, so the form now shows theirs. Make your change again if it is still needed.";
    hasUnsavedWork = () => false;
    await navigate(`/projects/${this.draft.id}`, { replace: true, leave: true });
  }

  /**
   * Saves anything waiting, so publishing uses the latest version. The timer of an edit can start another save
   * as the first one ends, so this goes on until nothing is left or a save failed.
   */
  private async flush(): Promise<void> {
    while (this.dirty || this.inFlight) {
      await this.save();
      if (this.failed) return;
    }
  }

  private async changeIcon(control: HTMLButtonElement): Promise<void> {
    const [file] = await pickFiles(false, ICON_TYPES);
    if (!file) return;
    const upload: Promise<boolean> = busy(control, () => uploadFile(file, { place: "projects" }, { isWanted: () => this.uploading === upload })).then((media) => {
      if (!media) return false;
      void refreshRail();
      // The person was asked before leaving, so a waiting Publish stops as well. A form opened since has the newer work.
      if (!this.isCurrent()) return false;
      // Removed, or changed again, while this one was on its way.
      if (this.uploading !== upload) return true;
      this.draft.fields.iconMediaId = media.id;
      this.draft.iconUrl = media.url;
      this.changed();
      return true;
    });
    this.uploading = upload;
    await upload.finally(() => this.uploading === upload && (this.uploading = null));
  }

  private removeIcon(): void {
    this.uploading = null;
    this.draft.fields.iconMediaId = null;
    this.draft.iconUrl = null;
    this.changed();
  }

  /** Moves this project in the list, which is stored on its own: the form's text is not part of it. */
  private move(step: number): void {
    const next = moveAmong(this.draft.all, this.draft.all, this.draft.id, step);
    if (!next) return;
    this.draft.all = next;
    void this.saveMove(next).catch((error: unknown) => this.orderFailed(error));
  }

  /** A project gets its place in the list with its first save, so a move saves a new one before it stores the order. */
  private async saveMove(next: ProjectRow[]): Promise<void> {
    // An imported project is at version 1 as well, with an address of its own and a place in the list.
    if (this.entry.version === 1 && this.entry.slug === placeholderSlug(this.entry.id)) {
      this.dirty = true;
      await this.flush();
      // Why it was not saved is on the screen already.
      if (this.failed) return this.showStoredPlace();
      await loadAllProjects();
    }
    await saveOrder(next);
  }

  /** Says why the order was not stored, and shows the place the project has. */
  private async orderFailed(error: unknown): Promise<void> {
    toast(errorMessage(error), "error");
    await this.showStoredPlace();
  }

  private async showStoredPlace(): Promise<void> {
    this.draft.all = withProject(await loadAllProjects(), this.entry);
    this.refreshPosition();
  }

  /** The form is drawn again once the project is out, so it takes no edits from the press until then. */
  private async publish(control: HTMLButtonElement): Promise<void> {
    await whileLocked([this.body, control], () => this.publishLatest(control, navigateFromHere()));
  }

  private async publishLatest(control: HTMLButtonElement, go: Navigate): Promise<void> {
    // Saving leaves such a link out, and the form is drawn again from what was saved.
    if (hasUnsavedLink(this.draft.fields.links)) return toast("A link has no address the site can use, so nothing was published. Complete the link or remove it.", "error");
    // The upload has said why it failed. The project does not go out with the old icon.
    if ((await this.uploading) === false || !(await uploadsReady())) return;
    await this.flush();
    // Someone who left while it was being saved chose to leave it as it was.
    if (this.failed || this.isReplaced || !this.isCurrent()) return;
    const done = await busy(control, async () => {
      try {
        const sent = api.post<{ version: number; live: boolean }>(`/entries/${encodeURIComponent(this.draft.id)}/publish`, { version: this.entry.version, scheduledFor: null });
        const kept = sent.then(({ version }) => void (this.entry = { ...this.entry, version }));
        this.publishing = kept.catch(() => undefined);
        await kept;
        return publishedMessage((await sent).live);
      } catch (error) {
        if (this.mustLoadNewer(error)) {
          await this.reloadAfterConflict();
          return null;
        }
        throw error;
      } finally {
        this.publishing = null;
      }
    });
    if (!done) return;
    toast(done);
    void refreshRail();
    // Anything that changed the form meanwhile is saved before it is drawn again.
    await this.flush();
    if (this.failed) return;
    await go(`/projects/${this.draft.id}`, { replace: true });
  }
}

const screen: Screen = {
  rail: "projects",
  leaveWarning: () => (hasUnsavedWork() || isUploadingHere() ? "Your last changes are still saving. Leave anyway?" : null),
  holdsUnsent: () => hasUnsavedLink(openLinks()),
  render(context) {
    hasUnsavedWork = () => false;
    openLinks = () => [];
    const loading = whileLoading("Loading project", projectSkeleton);
    const fail = (error: unknown) => loading.done(backLink(), pageHead("Project"), notice(errorMessage(error), "danger"));
    if (!can("pagesProjects")) {
      loading.done(backLink(), pageHead("Project"), notice("Only owners and editors work on projects.", "warn"));
    } else if (context.params.id === "new") {
      createProject().catch(fail);
    } else {
      const carried = carriedNotice;
      carriedNotice = null;
      loadDraft(context.params.id ?? "")
        .then(({ entry, draft }) => {
          // An answer for a project already left must not stand in for the one open now.
          if (!context.isCurrent()) return;
          const form = new ProjectForm(entry, draft, context.isCurrent);
          hasUnsavedWork = form.isUnsaved;
          openLinks = () => draft.fields.links;
          loading.done(...form.render(context, carried));
        })
        .catch(fail);
    }
    return loading.element;
  },
};

export default screen;
