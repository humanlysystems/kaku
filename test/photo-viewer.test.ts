// The full-screen photo view's logic (themes/shared/photo-viewer.js, MinimalLightbox mockup) and the
// loading frames in photos.css. The script hands its logic over on globalThis when there is no
// document, as in this runtime.

import { describe, expect, it } from "vitest";
import "../themes/shared/photo-viewer.js";
import photosCss from "../themes/shared/photos.css?raw";

interface ViewerLogic {
  step(index: number, step: number, count: number): number;
  counter(index: number, count: number): string;
  label(index: number, count: number): string;
  swipe(dx: number, dy: number): number;
  keyAction(key: string): "previous" | "next" | "close" | null;
  trapFocus<T>(controls: T[], current: T | null, backwards: boolean): T | null;
  startLoading(image: FakeImage, frame: FakeImage, photo: FakeImage): void;
}

/** Just the attribute and class calls startLoading makes on the view's image, its frame and the page's photo. */
class FakeImage {
  alt = "";
  readonly style = {
    height: "",
    properties: new Map<string, string>(),
    setProperty(name: string, value: string) { this.properties.set(name, value); },
    removeProperty(name: string) { this.properties.delete(name); },
  };
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name), contains: (name: string) => this.classes.has(name) };
  constructor(attributes: Record<string, string> = {}) {
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
    this.alt = attributes.alt ?? "";
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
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

  it("shows the loading frame, shaped like the photo, until the full-size file arrives, and clears a failure", () => {
    const image = new FakeImage();
    const frame = new FakeImage();
    logic.startLoading(image, frame, new FakeImage({ src: "/media/a.jpg", alt: "The harbour", width: "1600", height: "1000" }));
    expect([image.getAttribute("src"), image.getAttribute("width"), image.getAttribute("height"), image.alt]).toEqual(["/media/a.jpg", "1600", "1000", "The harbour"]);
    expect(image.classList.contains("loaded")).toBe(false);
    expect(frame.style.properties.get("--kaku-viewer-fit")).toBe("min(1600px, calc(var(--kaku-viewer-room) * 1.6))");
    // The file arrived, then the next photo's failed: moving on starts the frame's sheen again.
    image.classList.add("loaded");
    frame.setAttribute("data-failed", "The harbour");
    image.style.height = "400px";
    logic.startLoading(image, frame, new FakeImage({ src: "/media/b.jpg", alt: "A door" }));
    expect(image.classList.contains("loaded")).toBe(false);
    expect(frame.getAttribute("data-failed")).toBeNull();
    expect(image.style.height).toBe("");
    expect(frame.style.properties.size).toBe(0);
    expect(image.getAttribute("width")).toBeNull();
    // The same file shown again stays shown, since a cached file may not fire load again.
    image.classList.add("loaded");
    logic.startLoading(image, frame, new FakeImage({ src: "/media/b.jpg", alt: "A door" }));
    expect(image.classList.contains("loaded")).toBe(true);
  });

  it("keeps Tab inside the view", () => {
    const controls = ["close", "previous", "next"];
    expect(logic.trapFocus(controls, "next", false)).toBe("close");
    expect(logic.trapFocus(controls, "close", true)).toBe("next");
    expect(logic.trapFocus(controls, "previous", false)).toBeNull();
    expect(logic.trapFocus(controls, "page", false)).toBe("close");
  });
});

describe("photos.css", () => {
  it("shares the page's sheen, spinner and alt text with the view's frame", () => {
    for (const rule of [":is(.js .shot, .kaku-viewer-frame):not(:has(img.loaded)) { background: linear-gradient(", ":is(.js .shot, .kaku-viewer-frame):not(:has(img.loaded))::after {", ":is(.js .shot, .kaku-viewer-frame)[data-failed]:not(:has(img.loaded))::after { content: attr(data-failed);"]) expect(photosCss).toContain(rule);
  });

  it("sizes a photo in the text by its width and height up to the column instead of stretching it", () => {
    // No width rule may reach the img, or it would override the width attribute the frame is sized by.
    expect(photosCss).toContain(".shot img { display: block; height: auto; }");
    expect(photosCss).toContain(":where(:not(.photo-block)) > .shot img { width: 100%; }");
    expect(photosCss).toContain(".photo-block > .shot { width: fit-content; max-width: 100%; margin-inline: auto; }");
    expect(photosCss).toContain(".photo-block > .shot img { max-width: 100%; }");
  });
});
