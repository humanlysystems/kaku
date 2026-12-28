// Loading states for the list screens (LoadingList and LoadingMedia mockups). Screen readers hear one
// status line; the grey shapes appear only when loading takes longer than SKELETON_DELAY_MS, so a
// fast answer never flashes a skeleton (docs/design.md, "Admin at /ctrl").

import { type Child, h, replace } from "../dom";
import { screenGuard, untilLeft } from "../router";
import { session } from "../session";

const SKELETON_DELAY_MS = 150;
const LIST_SKELETON_ROWS = 8;
const MEDIA_SKELETON_TILES = 8;

/**
 * Keeps the loads of one list in order. Each load is told whether it is still the newest, so that an older
 * answer is not shown over a newer one. Once the screen is left none is either: cards drawn then would pass for
 * those of the screen open by that time, and take the read it waits for (item-actions.ts). On a page kept for
 * copying none is: drawing would replace what the person is copying. All of them are done as soon as the newest is, whether or not the older ones were ever
 * answered, and not before: a card stays locked until its list is drawn again. Leaving the screen ends them too, or
 * an action that waits for one would lock its item on every screen opened since.
 */
export function newestLoad(): (load: (isNewest: () => boolean) => Promise<void>) => Promise<void> {
  const stillHere = screenGuard();
  let turns = 0;
  let waiting: (() => void)[] = [];
  return async (load) => {
    // An action can end after its screen was left. The list there is read no more, and nobody waits for it.
    if (!stillHere()) return;
    await untilLeft(new Promise<void>((resolve, reject) => {
      const turn = ++turns;
      waiting.push(resolve);
      load(() => turn === turns && stillHere() && !session.keptToCopy)
        .catch((error: unknown) => (turn === turns ? reject(error) : undefined))
        .finally(() => {
          if (turn !== turns) return;
          for (const done of waiting) done();
          waiting = [];
        });
    }));
  };
}

/** One grey shape; its size comes from the classes, so no inline style is needed. */
export const bone = (...classes: string[]) => h("span", { class: ["skeleton", "lists-sk", ...classes], "aria-hidden": "true" });

export interface Loading {
  element: HTMLElement;
  /** Replaces the loading state with the screen's content. */
  done: (...children: Child[]) => void;
}

/** A holder that announces `label`, shows `skeleton()` after a short delay, then the content. */
export function whileLoading(label: string, skeleton: () => HTMLElement, holderClass = "lists-screen"): Loading {
  const element = h("div", { class: holderClass, "aria-busy": "true" }, h("p", { class: "vh", role: "status" }, label));
  const timer = window.setTimeout(() => element.append(skeleton()), SKELETON_DELAY_MS);
  return {
    element,
    done: (...children) => {
      window.clearTimeout(timer);
      element.removeAttribute("aria-busy");
      replace(element, ...children);
    },
  };
}

const skeletonHead = () => h("div", { class: "lists-sk-head" }, bone("lists-sk-title"), bone("lists-sk-action"));
const chipBones = (widths: string[]) => h("div", { class: "lists-sk-chips" }, widths.map((width) => bone("lists-sk-chip", width)));

/** LoadingList: title, chips and search, then a panel of rows. */
export function listSkeleton(): HTMLElement {
  const row = () => h("div", { class: "lists-sk-row" }, bone("lists-sk-name"), bone("lists-sk-pill"), bone("lists-sk-meta"), bone("lists-sk-date"));
  return h(
    "div",
    { class: "lists-sk-screen", "aria-hidden": "true" },
    skeletonHead(),
    h("div", { class: "lists-sk-tools" }, chipBones(["lists-sk-w64", "lists-sk-w100", "lists-sk-w80", "lists-sk-w96"]), bone("lists-sk-search")),
    h("section", { class: ["panel", "lists-sk-panel"] }, Array.from({ length: LIST_SKELETON_ROWS }, row)),
  );
}

/** LoadingMedia: title, folder chips, a grid of squares and the detail panel. */
export function mediaSkeleton(): HTMLElement {
  return h(
    "div",
    { class: "lists-sk-screen", "aria-hidden": "true" },
    skeletonHead(),
    chipBones(["lists-sk-w50", "lists-sk-w64", "lists-sk-w64", "lists-sk-w80", "lists-sk-w70"]),
    h(
      "div",
      { class: "media-body" },
      h("div", { class: "media-grid" }, Array.from({ length: MEDIA_SKELETON_TILES }, () => bone("lists-sk-tile"))),
      h("div", { class: ["panel", "media-detail"] }, bone("lists-sk-preview"), bone("lists-sk-w70p"), bone("lists-sk-w50p"), bone("lists-sk-field"), bone("lists-sk-w60p"), bone("lists-sk-w40p")),
    ),
  );
}
