// The full-screen photo view's logic (themes/shared/photo-viewer.js, MinimalLightbox mockup). The
// script hands its logic over on globalThis when there is no document, as in this runtime.

import { describe, expect, it } from "vitest";
import "../themes/shared/photo-viewer.js";

interface ViewerLogic {
  step(index: number, step: number, count: number): number;
  counter(index: number, count: number): string;
  label(index: number, count: number): string;
  swipe(dx: number, dy: number): number;
  keyAction(key: string): "previous" | "next" | "close" | null;
  trapFocus<T>(controls: T[], current: T | null, backwards: boolean): T | null;
}

const logic = (globalThis as unknown as { kakuPhotoViewerLogic: ViewerLogic }).kakuPhotoViewerLogic;

describe("photo viewer", () => {
  it("counts from 1 and names the dialog", () => {
    expect(logic.counter(2, 8)).toBe("3 of 8");
    expect(logic.label(2, 8)).toBe("Photo 3 of 8, full screen");
  });

  it("wraps around at either end", () => {
    expect([logic.step(7, 1, 8), logic.step(0, -1, 8), logic.step(3, 1, 8)]).toEqual([0, 7, 4]);
  });

  it("moves with the arrow keys and closes with Escape", () => {
    expect(["ArrowLeft", "ArrowRight", "Escape", "Enter"].map(logic.keyAction)).toEqual(["previous", "next", "close", null]);
  });

  it("takes a mostly sideways move of 50 pixels as a swipe", () => {
    expect([logic.swipe(-80, 10), logic.swipe(80, 10), logic.swipe(30, 0), logic.swipe(60, 60)]).toEqual([1, -1, 0, 0]);
  });

  it("keeps Tab inside the view", () => {
    const controls = ["close", "previous", "next"];
    expect(logic.trapFocus(controls, "next", false)).toBe("close");
    expect(logic.trapFocus(controls, "close", true)).toBe("next");
    expect(logic.trapFocus(controls, "previous", false)).toBeNull();
    expect(logic.trapFocus(controls, "page", false)).toBe("close");
  });
});
