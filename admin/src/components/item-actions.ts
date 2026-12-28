// Actions on one item of a list, such as Remove in a row. An action on another item, a search or an upload draws
// the list again, and the new row has fresh buttons: without this they start an action that is still under way
// once more, or a second one against it.

import { hold } from "../holds";
import { router, screenGuard } from "../router";
import { busy } from "./ui";

interface UnderWay {
  /** Settles once the action is over, whatever came of it. */
  over: Promise<void>;
  isOver: boolean;
  /** The screen it was started on, and the one open when it ended. */
  openedOn: number;
  endedOn: number;
  /** The list being read again because of it: once, for every place that shows the item and whatever that read draws. */
  reread: Promise<unknown> | null;
}

/**
 * The last action on each item, by what the item is and its ID. One that ended on a later screen than it began on
 * stays until that screen has read its list again: what it shows may have been read before the action was done.
 */
const underWay = new Map<string, UnderWay>();

/**
 * Reads the list again after an action from an earlier screen. What this read draws joins it here: a read of its own
 * would draw again and never end, and each one would count as activity of someone who may have gone.
 */
async function readAgain(item: string, earlier: UnderWay, reload: () => Promise<unknown>): Promise<void> {
  const stillHere = screenGuard();
  await earlier.over;
  // A screen left while it waited reads nothing, and its answer would stand in for the read of the one open now.
  if (!stillHere()) return;
  await (earlier.reread ??= reload()).catch(() => undefined);
  if (underWay.get(item) === earlier) underWay.delete(item);
}

/** Every place on the page that shows the item's buttons: a list drawn again meanwhile, or a note beside it. */
const drawnFor = (item: string, area: HTMLElement): HTMLElement[] => [area, ...[...document.querySelectorAll<HTMLElement>("[data-item]")].filter((one) => one !== area && one.dataset.item === item)];

/**
 * Runs the actions of one item, one at a time, as `busy` does. `area` holds the item's buttons and takes no input
 * meanwhile, also when it is drawn while an action from an earlier drawing is still under way. `reload` reads the
 * list again: an action reloads only the screen it was started on, and one opened since may show the item as it was.
 */
export function itemActions(item: string, area: HTMLElement, reload: () => Promise<unknown>): <T>(control: HTMLButtonElement | null, action: () => Promise<T>) => Promise<T | undefined> {
  area.dataset.item = item;
  const earlier = underWay.get(item);
  if (earlier?.isOver && earlier.endedOn !== router.opened) underWay.delete(item);
  else if (earlier) void (earlier.openedOn === router.opened ? earlier.over : readAgain(item, earlier, reload)).finally(hold([area]));
  return async (control, action) => {
    if (underWay.get(item)?.isOver === false) return undefined;
    const free = hold(drawnFor(item, area));
    let end: () => void = () => undefined;
    const current: UnderWay = { over: new Promise((resolve) => (end = resolve)), isOver: false, openedOn: router.opened, endedOn: 0, reread: null };
    underWay.set(item, current);
    try {
      return await busy(control, action);
    } finally {
      Object.assign(current, { isOver: true, endedOn: router.opened });
      if (current.openedOn === router.opened) underWay.delete(item);
      end();
      free();
    }
  };
}
