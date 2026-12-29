// The box over the library while older pictures are left to check (everyday mockup, 1): Check pictures asks the server for
// a few at a time (src/media/repair.ts) until none is left, or the person stops or leaves. What is left waits.

import { api } from "../api";
import { h, replace } from "../dom";
import { screenGuard } from "../router";
import { can } from "../session";
import { progressBar } from "./import-parts";
import { button, errorMessage, toast } from "./ui";

const API = "/media/check";

interface PictureCheck {
  sizesFixed: number;
  placesRemoved: number;
  unreadable: number;
  left: number;
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

function findings({ sizesFixed, placesRemoved, unreadable }: PictureCheck): string {
  const parts = [
    sizesFixed && `${counted(sizesFixed, "upright photo has its right shape", "upright photos have their right shape")} again.`,
    placesRemoved && `${counted(placesRemoved, "photo no longer says where it was taken", "photos no longer say where they were taken")}; you can still download the files as you uploaded them. Someone who has already opened a photo may keep the old copy in their browser.`,
    unreadable && `${counted(unreadable, "file could not be read and stays as it is", "files could not be read and stay as they are")}.`,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "None of them needed a change.";
}

/** Empty for people who may not change others' files, and when nothing is left to check. `changed` reads the library again. */
export function pictureCheck(changed: () => Promise<void>): HTMLElement {
  const holder = h("div", { class: "media-check-holder" });
  if (!can("editOthers")) return holder;
  const stillHere = screenGuard();
  const found: PictureCheck = { sizesFixed: 0, placesRemoved: 0, unreadable: 0, left: 0 };
  let total = 0;
  let state: "waiting" | "running" | "stopping" = "waiting";

  const box = (title: string, details: (HTMLElement | string)[], action: HTMLElement): void => {
    const hadFocus = holder.contains(document.activeElement);
    replace(holder, h("section", { class: ["panel", "media-check"], "aria-label": "Older pictures" }, h("div", { class: "media-check-text", role: "status" }, h("strong", {}, title), details), action));
    if (hadFocus) action.focus();
  };
  const hint = (text: string) => h("span", { class: "hint" }, text);

  function draw(): void {
    const { left } = found;
    if (state !== "waiting") {
      const done = total - left;
      const bar = progressBar(Math.round((done / total) * 100), { label: "Pictures checked" }, true);
      const stop = button("Stop", () => ((state = "stopping"), draw()), { kind: "btn2" });
      stop.disabled = state === "stopping";
      return box(`Checking pictures: ${done} of ${total}`, [bar, hint("You can leave this page. The rest wait until you come back.")], stop);
    }
    if (!left) return box(counted(total, "picture checked", "pictures checked"), [hint(findings(found))], button("Done", () => replace(holder), { kind: "btn2" }));
    box(
      counted(left, "older picture", "older pictures") + (left < total ? " left to check" : " to check"),
      [hint("Pictures added before this version of Kaku can say where they were taken, and upright phone photos can have the wrong shape. Checking puts both right. Addresses stay the same, and the files as you uploaded them are kept.")],
      button(left < total ? "Continue" : "Check pictures", () => void run(), { kind: "btn2" }),
    );
  }

  async function run(): Promise<void> {
    state = "running";
    draw();
    try {
      // Read again before each request: Stop changes it while a request is under way.
      while (found.left && (state as string) === "running" && stillHere()) {
        const next = await api.post<PictureCheck>(API, {});
        for (const key of ["sizesFixed", "placesRemoved", "unreadable"] as const) found[key] += next[key];
        found.left = next.left;
        if (stillHere() && state === "running") draw();
      }
    } catch (error) {
      if (stillHere()) toast(errorMessage(error), "error");
    }
    if (!stillHere()) return;
    state = "waiting";
    draw();
    if (found.sizesFixed || found.placesRemoved) await changed();
  }

  void api
    .get<{ left: number }>(API)
    .then(({ left }) => {
      if (!left || !stillHere()) return;
      total = found.left = left;
      draw();
    })
    // The library works without this box, which the next visit asks for again.
    .catch(() => undefined);
  return holder;
}
