// The state beside Save changes (appearance-style mockup): Live, Not saved, Saving…, Saved. Updating
// site…, or Update failed with Retry. It follows the update the last save started until visitors get
// it, also after a reload, and then asks no more.

import { api } from "../api";
import { h } from "../dom";
import type { AppearanceStore, UpdateStage } from "./appearance-state";
import { errorMessage, toast } from "./ui";

const LOOK: Record<UpdateStage | "unsaved", { text: string; kind?: string }> = {
  live: { text: "Live", kind: "ok" },
  unsaved: { text: "Not saved" },
  saving: { text: "Saving…", kind: "busy" },
  updating: { text: "Saved. Updating site…", kind: "busy" },
  failed: { text: "Update failed.", kind: "bad" },
};

const shownStage = (store: AppearanceStore): keyof typeof LOOK => (store.stage === "live" && store.dirty() ? "unsaved" : store.stage);

/** The first question comes soon, since most updates take about a second; the next ones come further apart. */
const ASK_AFTER_MS = [400, 800, 1_500, 3_000, 5_000];

/** Follows the update until it is live or has failed. Returns how to stop. */
export function followUpdate(store: AppearanceStore): () => void {
  let timer = 0;
  let asked = 0;
  let isStopped = false;
  const ask = async () => {
    const { job } = store;
    try {
      const { stage } = await api.get<{ stage: UpdateStage }>(`/update-stage${job ? `?job=${job}` : ""}`);
      // An answer about an earlier save says nothing about this one.
      if (isStopped || store.job !== job || store.stage === "saving") return;
      if (stage !== store.stage) store.setStage(stage);
    } catch {
      // Not knowing is not a failed update: the state stays and the next question may get through.
    }
    if (!isStopped && store.stage === "updating") wait();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void ask(), ASK_AFTER_MS[Math.min(asked, ASK_AFTER_MS.length - 1)]);
    asked += 1;
  };
  let last = store.stage;
  store.onChange(() => {
    if (store.stage === last) return;
    last = store.stage;
    asked = 0;
    if (last === "updating" && !isStopped) wait();
  });
  // A reload forgets the stage, so the first question asks where the site stands.
  if (last !== "saving") void ask();
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}

async function retry(store: AppearanceStore): Promise<void> {
  try {
    await api.post("/dashboard/retry");
    store.job = null;
    store.setStage("updating");
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** The state as an element that keeps itself up to date. Only one of several on a page is read out. */
export function stateLabel(store: AppearanceStore, isReadOut: boolean): HTMLElement {
  const element = h("span", { class: "st-state", role: isReadOut ? "status" : undefined });
  const draw = () => {
    const stage = shownStage(store);
    if (element.dataset.shown === stage) return;
    const { text, kind = "" } = LOOK[stage];
    Object.assign(element.dataset, { shown: stage, kind });
    element.replaceChildren(h("span", {}, text));
    if (stage === "failed") element.append(h("button", { type: "button", class: "st-link", onclick: () => void retry(store) }, "Retry"));
  };
  draw();
  store.onChange(draw);
  return element;
}
