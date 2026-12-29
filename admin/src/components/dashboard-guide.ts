// The first-run guide at the top of an owner's dashboard (home-projects-guide mockup): four steps that tick themselves
// once they have happened on the site. It goes when all four are done, or when the owner hides it.

import { api } from "../api";
import { h } from "../dom";
import { icon } from "../icons";
import { errorMessage, linkButton, toast } from "./ui";

type StepId = "name" | "theme" | "post" | "page";

/** What the server knows of the guide (src/api/dashboard.ts, setupGuide); `open` once this owner has seen it. */
export interface Guide {
  steps: Record<StepId, boolean>;
  open: boolean;
}

const STEPS: { id: StepId; title: string; text: string; action: string; to: string }[] = [
  { id: "name", title: "Name your site", text: "The name goes in your header and in search results.", action: "Open settings", to: "/settings" },
  { id: "theme", title: "Pick a theme", text: "Change it whenever you like. Your posts stay as they are.", action: "See themes", to: "/appearance" },
  { id: "post", title: "Publish a post", text: "It is on your site a moment after you publish.", action: "Write a post", to: "/posts/new" },
  { id: "page", title: "Add an About page", text: "Tell visitors who you are, then put it in your menu.", action: "Write the page", to: "/pages/new" },
];

const saveState = (state: "open" | "closed"): Promise<unknown> => api.put("/dashboard/guide", { state });
/** For what the dashboard notes by itself: when that fails, the next visit does it again. */
const noteState = (state: "open" | "closed"): void => void saveState(state).catch(() => undefined);

function stepItem(step: (typeof STEPS)[number], isDone: boolean, isNext: boolean): HTMLElement {
  return h(
    "li",
    { class: ["guide-step", isDone && "guide-done"] },
    h("span", { class: "guide-mark" }, icon("check", 12, 3)),
    h("b", {}, step.title, isDone ? h("span", { class: "vh" }, ", done") : null),
    h("p", {}, step.text),
    isDone ? null : linkButton(step.action, step.to, { kind: isNext ? "btn" : "btn2" }),
  );
}

export function setupGuide(guide: Guide | null): HTMLElement | null {
  if (!guide) return null;
  const done = STEPS.filter((step) => guide.steps[step.id]);
  if (done.length === STEPS.length) {
    noteState("closed");
    // A site that had everything before its owner saw the guide has nothing to be told.
    if (guide.open) toast("Your site is set up.");
    return null;
  }
  if (!guide.open) noteState("open");
  const next = STEPS.find((step) => !guide.steps[step.id]);
  const hide = h("button", { type: "button", class: "guide-hide", onclick: () => show(false) }, "Hide this");
  const panel = h(
    "section",
    { class: ["panel", "dash-card", "guide"], "aria-labelledby": "guide-title" },
    h("div", { class: "dash-card-head" }, h("h2", { class: "dash-title", id: "guide-title" }, "Set up your site", h("span", { class: ["dash-sub", "guide-count"] }, `${done.length} of ${STEPS.length} done`)), hide),
    h("ol", { class: "guide-steps" }, STEPS.map((step) => stepItem(step, guide.steps[step.id], step === next))),
  );

  function show(isShown: boolean): void {
    panel.hidden = !isShown;
    if (isShown) hide.focus();
    else toast("Guide hidden.", "info", () => show(true));
    saveState(isShown ? "open" : "closed").catch((error: unknown) => {
      panel.hidden = isShown;
      toast(errorMessage(error), "error");
    });
  }
  return panel;
}
