// The project form (ProjectEditor and ProjectEditorPortfolio mockups). Changes save on their own a moment after typing stops,
// like the post editor; Publish puts the saved working copy on the site. /projects/new makes a
// draft project first and then shows its form at its own address.

import { api, ApiError } from "../api";
import { ago } from "../components/format";
import { whileLoading } from "../components/lists-loading";
import { pickManyFromMedia } from "../components/editor-media-picker";
import { tagNames } from "../components/editor-publish-fields";
import { backLink, basicsPanel, detailsPanel, type FormActions, linksPanel, photosPanel, placePanel, previewAside, previewCard, type ProjectDraft, projectSkeleton, savableLinks, slugFromName } from "../components/lists-project-form";
import { loadAllProjects, moveAmong, projectFields, saveOrder } from "../components/lists-projects";
import { busy, button, errorMessage, linkButton, notice, pageHead, toast } from "../components/ui";
import { pickFiles, uploadFile } from "../components/upload";
import type { MediaItem } from "../components/upload";
import { h, replace } from "../dom";
import { navigate, type Screen, type ScreenContext } from "../router";
import { can } from "../session";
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
  menu_order: number;
  fields_json: string;
  updated_at: string;
}

/** A notice carried across the reload that follows a stale save. */
let carriedNotice: string | null = null;
/** Read by leaveWarning, which the router asks before leaving the screen. */
let hasUnsavedWork: () => boolean = () => false;

async function createProject(): Promise<void> {
  const { id } = await api.post<{ id: string }>("/entries", { type: "project" });
  // A new project goes to the end of the list rather than the top, where menu_order 0 would put it.
  const [all, { entry }] = await Promise.all([loadAllProjects(), api.get<{ entry: ProjectEntry }>(`/entries/${encodeURIComponent(id)}`)]);
  const last = Math.max(0, ...all.filter((row) => row.id !== id).map((row) => row.menu_order + 1));
  await api.put(`/entries/${encodeURIComponent(id)}`, { version: entry.version, menu_order: last });
  await refreshRail();
  await navigate(`/projects/${id}`, { replace: true });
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

/** Everything the form needs: the entry, the full ordered list, the section and the icon. */
async function loadDraft(id: string): Promise<{ entry: ProjectEntry; draft: ProjectDraft }> {
  const [{ entry, tags }, all, section] = await Promise.all([api.get<{ entry: ProjectEntry; tags: string[] }>(`/entries/${encodeURIComponent(id)}`), loadAllProjects(), loadSections()]);
  const fields = projectFields(entry.fields_json);
  const draft: ProjectDraft = { id, title: entry.title, slug: entry.slug, fields, tags, iconUrl: await iconAddress(fields.iconMediaId), all, sectionName: section.name, sectionPath: section.path };
  return { entry, draft };
}

/** Kinds used on other projects, most used first, for the Kind field. */
const projectKinds = (): Promise<string[]> =>
  api
    .get<{ kinds: string[] }>("/project-kinds")
    .then((data) => data.kinds)
    .catch(() => []);

/** Uploads photos picked from the computer into media/projects/, saying which one failed. */
async function uploadPhotos(): Promise<MediaItem[]> {
  const uploaded: MediaItem[] = [];
  for (const file of await pickFiles(true, PHOTO_TYPES)) {
    toast(`Uploading ${file.name}…`);
    try {
      uploaded.push(await uploadFile(file, { place: "projects" }));
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  }
  return uploaded;
}

class ProjectForm {
  private timer = 0;
  private inFlight: Promise<void> | null = null;
  private dirty = false;
  private failed: string | null = null;
  private savedAt: string;
  private readonly statusLine = h("p", { class: "pe-status", role: "status" });
  private readonly title = h("h1", { class: "page-title" });
  private readonly preview = h("div");
  private refreshAddress = () => {};
  /** Never-published projects take their address from the name, as WordPress does for drafts. */
  private slugFollowsName: boolean;

  constructor(
    private entry: ProjectEntry,
    private readonly draft: ProjectDraft,
  ) {
    this.savedAt = entry.updated_at;
    this.slugFollowsName = entry.status === "draft" && (entry.slug.startsWith("draft-") || entry.slug === slugFromName(entry.title));
  }

  isUnsaved = (): boolean => this.dirty || this.inFlight !== null;

  render(context: ScreenContext, carried: string | null): HTMLElement[] {
    const refreshTimer = window.setInterval(() => this.drawStatus(), SAVED_LABEL_REFRESH_MS);
    context.onLeave(() => window.clearInterval(refreshTimer));
    const actions: FormActions = { changed: () => this.changed(), changeIcon: (control) => this.changeIcon(control), removeIcon: () => this.removeIcon(), move: (step) => this.move(step) };
    const place = placePanel(this.draft, actions);
    this.refreshAddress = place.refreshAddress;
    this.drawTitle();
    this.drawStatus();
    this.drawPreview();
    return [
      backLink(),
      carried ? notice(carried, "warn") : null,
      h("header", { class: "page-head" }, this.title, h("span", { class: "page-actions" }, this.publishingActions())),
      this.statusLine,
      h(
        "div",
        { class: "pe-body" },
        h(
          "div",
          { class: "pe-main" },
          basicsPanel(this.draft, actions, () => this.nameChanged()),
          detailsPanel(this.draft, actions, projectKinds(), tagNames()),
          photosPanel(this.draft, actions, { pickImages: (limit) => pickManyFromMedia({ title: "Choose photos for the project", limit, upload: () => uploadPhotos() }) }),
          linksPanel(this.draft, actions),
          place.element,
        ),
        previewAside(this.draft, this.preview),
      ),
    ].filter((part): part is HTMLElement => Boolean(part));
  }

  /** Unpublish sits in the page editor's menu, behind "Write the page", as it does for posts and pages. */
  private publishingActions(): HTMLElement[] {
    const published = this.entry.status === "published";
    return [
      linkButton("Cancel", "/projects", { kind: "btn2" }),
      button(published ? "Publish changes" : "Publish", (event) => void this.publish(event.currentTarget as HTMLButtonElement)),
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
    this.dirty = true;
    this.failed = null;
    this.drawStatus();
    this.drawPreview();
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), AUTOSAVE_DELAY_MS);
  }

  /** Saves the draft; a change made while a save is running is saved right after it. */
  private async save(): Promise<void> {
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
    const position = this.draft.all.findIndex((row) => row.id === this.draft.id);
    const body = { version: this.entry.version, title: this.draft.title, slug: this.draft.slug, menu_order: position, tags: this.draft.tags, fields: { ...this.draft.fields, links: savableLinks(this.draft.fields.links) } };
    try {
      const saved = await api.put<{ version: number; updatedAt: string }>(`/entries/${encodeURIComponent(this.draft.id)}`, body);
      this.entry = { ...this.entry, version: saved.version, menu_order: position, slug: this.draft.slug };
      const row = this.draft.all[position];
      if (row) Object.assign(row, { version: saved.version, menu_order: position });
      this.savedAt = saved.updatedAt;
    } catch (error) {
      await this.saveFailed(error, retriedSlug);
    }
  }

  private async saveFailed(error: unknown, retriedSlug: boolean): Promise<void> {
    if (error instanceof ApiError && error.status === 409 && error.body.code === "stale_version") return this.reloadAfterConflict();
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
    window.clearTimeout(this.timer);
    this.dirty = false;
    carriedNotice = "Someone saved a newer version of this project, so the form now shows theirs. Make your change again if it is still needed.";
    hasUnsavedWork = () => false;
    await navigate(`/projects/${this.draft.id}`, { replace: true });
  }

  /** Saves anything waiting, so publishing uses the latest version. */
  private async flush(): Promise<void> {
    if (this.dirty) await this.save();
    else if (this.inFlight) await this.inFlight;
  }

  private async changeIcon(control: HTMLButtonElement): Promise<void> {
    const [file] = await pickFiles(false, ICON_TYPES);
    if (!file) return;
    const media = await busy(control, () => uploadFile(file, { place: "projects" }));
    if (!media) return;
    this.draft.fields.iconMediaId = media.id;
    this.draft.iconUrl = media.url;
    this.changed();
  }

  private removeIcon(): void {
    this.draft.fields.iconMediaId = null;
    this.draft.iconUrl = null;
    this.changed();
  }

  /** Moves this project; the others that shift are saved here, this one with its own form. */
  private move(step: number): void {
    const next = moveAmong(this.draft.all, this.draft.all, this.draft.id, step);
    if (!next) return;
    this.draft.all = next;
    this.changed();
    void saveOrder(next, this.draft.id).catch((error: unknown) => toast(errorMessage(error), "error"));
  }

  private async publish(control: HTMLButtonElement): Promise<void> {
    await this.flush();
    if (this.failed) return;
    const done = await busy(control, async () => {
      try {
        await api.post(`/entries/${encodeURIComponent(this.draft.id)}/publish`, { version: this.entry.version, scheduledFor: null });
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.body.code === "stale_version") {
          await this.reloadAfterConflict();
          return false;
        }
        throw error;
      }
    });
    if (!done) return;
    toast("Published.");
    await navigate(`/projects/${this.draft.id}`, { replace: true });
  }
}

const screen: Screen = {
  rail: "projects",
  leaveWarning: () => (hasUnsavedWork() ? "Your last changes are still saving. Leave anyway?" : null),
  render(context) {
    hasUnsavedWork = () => false;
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
          const form = new ProjectForm(entry, draft);
          hasUnsavedWork = form.isUnsaved;
          loading.done(...form.render(context, carried));
        })
        .catch(fail);
    }
    return loading.element;
  },
};

export default screen;
