// Tools › Import: /tools/import/:source is the upload step, and
// /tools/import/:source/:id shows an import by its state: the preview before it starts, the
// progress while it runs (asking the server again every few seconds), and the report once it ends.
// Owners only.

import { api } from "../api";
import { h } from "../dom";
import { notFoundPage, ownersOnly } from "../components/integration-page";
import { doneScreen } from "../components/import-done";
import { IMPORT_SOURCE_NAMES, type ImportFound, type ImportView, isImportSource } from "../components/import-parts";
import { previewScreen } from "../components/import-preview";
import { progressScreen } from "../components/import-progress";
import { uploadScreen } from "../components/import-upload";
import { groupsSkeleton, loadingAfterDelay } from "../components/settings-rows";
import { errorMessage, notice } from "../components/ui";
import { navigateFromHere, type Screen, type ScreenContext } from "../router";
import { can } from "../session";
import { refreshRail } from "../shell";

const RUNNING = new Set(["running", "stopping"]);

function loading(holder: HTMLElement, title: string): () => void {
  return loadingAfterDelay(holder, `Loading ${title}`, () => h("div", { class: "int-stack" }, groupsSkeleton()));
}

/** The upload step; an import already under way, or a file read and not yet started, is shown instead. */
function upload(source: keyof typeof IMPORT_SOURCE_NAMES): HTMLElement {
  const go = navigateFromHere();
  const holder = h("div", { class: "int-stack" });
  const stop = loading(holder, "the import");
  api
    .get<{ import: { id: string; source: string; status: string } | null }>("/imports/active")
    .then(async ({ import: active }) => {
      if (active && RUNNING.has(active.status)) return go(`/tools/import/${active.source}/${active.id}`, { replace: true });
      const ready = active && active.source === source ? await api.get<{ found: ImportFound }>(`/imports/${active.id}`) : null;
      stop();
      holder.replaceChildren(uploadScreen(source, ready && active ? { id: active.id, found: ready.found } : null));
    })
    .catch((error: unknown) => {
      stop();
      holder.replaceChildren(notice(errorMessage(error), "danger", "warning"));
    });
  return holder;
}

/** `polled` when nobody asked for this view, so reading the counts must not keep them signed in either. */
function show(view: ImportView, polled: boolean): HTMLElement {
  if (view.import.status === "ready") return previewScreen(view);
  if (RUNNING.has(view.import.status)) return progressScreen(view);
  void refreshRail(polled);
  return doneScreen(view);
}

function importPage(id: string, context: ScreenContext): HTMLElement {
  const holder = h("div", { class: "int-stack" });
  const stop = loading(holder, "the import");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left = false;
  context.onLeave(() => {
    left = true;
    clearTimeout(timer);
  });
  const load = async (first: boolean): Promise<void> => {
    try {
      const view = await api.get<ImportView>(`/imports/${encodeURIComponent(id)}`, { background: !first });
      if (left) return;
      if (first) stop();
      // The preview keeps what the owner has chosen, so it is drawn once and never redrawn by a poll.
      if (first || view.import.status !== "ready") holder.replaceChildren(show(view, !first));
      if (RUNNING.has(view.import.status)) timer = setTimeout(() => void load(false), view.pollMs);
    } catch (error) {
      if (left) return;
      if (first) stop();
      if (first) holder.replaceChildren(notice(errorMessage(error), "danger", "warning"));
      else timer = setTimeout(() => void load(false), 10_000);
    }
  };
  void load(true);
  return holder;
}

const screen: Screen = {
  rail: "tools",
  render(context) {
    const source = context.params.source ?? "";
    if (!isImportSource(source)) return notFoundPage("Import");
    const title = `Import from ${IMPORT_SOURCE_NAMES[source]}`;
    if (!can("settings")) return ownersOnly(title);
    return context.params.id ? importPage(context.params.id, context) : upload(source);
  },
};

export default screen;
