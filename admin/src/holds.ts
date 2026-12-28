// Parts of a screen that take no input while something is under way, such as a form during its save. All of
// them go through here, because a page kept for copying after its session ended must let go of them: text in
// a part that takes no input cannot be selected, and the save may never be answered.

import { router } from "./router";
import { session } from "./session";

interface Held {
  /** How many steps hold the part, as two buttons can save the same form at once: the last one frees it. */
  steps: number;
  /** The screen it is on. */
  openedOn: number;
  /** Held until the person has confirmed who they are. They have typed nothing in it, so there is nothing to copy. */
  isGate: boolean;
}
const holds = new Map<HTMLElement, Held>();

/** Holds the parts and returns what frees them again. On a page kept for copying nothing is held but a gate. */
export function hold(parts: HTMLElement[], isGate = false): () => void {
  if (session.keptToCopy && !isGate) return () => undefined;
  // A step that never ends, such as a question left with Back, would keep its whole screen in memory.
  for (const [part, { openedOn }] of holds) if (openedOn !== router.opened) holds.delete(part);
  for (const part of parts) {
    holds.set(part, { steps: (holds.get(part)?.steps ?? 0) + 1, openedOn: router.opened, isGate });
    part.inert = true;
  }
  let isHeld = true;
  return () => {
    if (!isHeld) return;
    isHeld = false;
    for (const part of parts) {
      const left = (holds.get(part)?.steps ?? 1) - 1;
      if (left > 0) holds.set(part, { steps: left, openedOn: router.opened, isGate });
      else holds.delete(part);
      part.inert = left > 0;
    }
  };
}

/** Whether the element is in a part that is held. */
export const isHeld = (element: HTMLElement): boolean => [...holds.keys()].some((part) => part.contains(element));

/** Frees every part on the page that may hold their work, for someone who stays to copy it. */
export function freeHolds(): void {
  for (const [part, { isGate }] of holds) {
    if (isGate) continue;
    part.inert = false;
    holds.delete(part);
  }
}
