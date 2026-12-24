// Admin controls drawn on a stand-in document (test/fake-dom.ts): the gallery's caption limit, help
// line and drag state (EditorGallery mockup), Show on for new sections in Sharing, the add-a-passkey
// reminder (AccountSecurity mockup), the Style preview's sample photo (AppearanceStylePhotos mockup)
// and the "Where" of a sign-in.

import { beforeAll, describe, expect, it } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { GALLERY_LIMITS } from "../src/config";

installFakeDocument();
// The admin modules build elements as they load, so they come in only once the document is there.
let gallery: typeof import("#admin/components/editor-gallery");
let sharing: typeof import("#admin/components/settings-sharing");
let reminders: typeof import("#admin/components/passkey-reminder");
let style: typeof import("#admin/components/appearance-style-tab");
let signIns: typeof import("#admin/components/people-signins");

beforeAll(async () => {
  [gallery, sharing, reminders, style, signIns] = await Promise.all([
    import("#admin/components/editor-gallery"),
    import("#admin/components/settings-sharing"),
    import("#admin/components/passkey-reminder"),
    import("#admin/components/appearance-style-tab"),
    import("#admin/components/people-signins"),
  ]);
});

const photos = (count: number) => Array.from({ length: count }, (_, index) => ({ src: `/media/photo-${index + 1}.jpg`, alt: `Photo ${index + 1}`, caption: "" }));

/** A gallery node view over a stand-in node and editor view; `written` collects the attributes each change writes. */
function drawGallery(count = 3) {
  const node = { type: "gallery", nodeSize: 1, attrs: { layout: "grid", images: photos(count) } };
  const written: { images: { caption: string }[] }[] = [];
  const view = {
    state: { tr: { setNodeMarkup: (_position: number, _type: null, attrs: { images: { caption: string }[] }) => attrs } },
    dispatch: (attrs: { images: { caption: string }[] }) => written.push(attrs),
    focus: () => undefined,
  };
  const nodeView = gallery.galleryView({ pickImages: async () => [] })(node, view, () => 0);
  return { dom: nodeView.dom as FakeElement, written };
}

describe("a gallery in the editor", () => {
  it("keeps a caption to the server's limit", () => {
    expect(gallery.GALLERY_CAPTION_MAX).toBe(GALLERY_LIMITS.captionChars);
    expect(gallery.galleryCaption("x".repeat(400))).toHaveLength(GALLERY_LIMITS.captionChars);
    expect(gallery.galleryCaption("Two\nlines")).toBe("Two lines");
    const { dom, written } = drawGallery();
    const caption = dom.querySelector("textarea")!;
    expect(caption.getAttribute("maxlength")).toBe(String(GALLERY_LIMITS.captionChars));
    caption.value = "y".repeat(500);
    caption.dispatchEvent(new FakeEvent("input"));
    expect(written.at(-1)?.images[0]?.caption).toHaveLength(GALLERY_LIMITS.captionChars);
  });

  it("carries the mockup's line of help under the photos", () => {
    const hint = drawGallery().dom.querySelector("p.ed-gallery-hint");
    expect(hint?.textContent).toBe("Drag a photo by its handle to move it; the line shows where it lands. Each photo also has Remove. Each photo has its own caption. Add images picks more from Media or uploads new ones.");
  });

  it("leaves an empty Moving photo slot and drags a picture of the whole photo", () => {
    const { dom } = drawGallery();
    const figure = dom.querySelectorAll("figure.ed-gallery-item")[0]!;
    expect(figure.querySelector("span.ed-gallery-moving-label")?.textContent).toBe("Moving photo 1");
    let dragImage: FakeElement | null = null;
    const dataTransfer = { effectAllowed: "", setData: () => undefined, setDragImage: (element: FakeElement) => (dragImage = element) };
    figure.querySelector("button.ed-gallery-grip")!.dispatchEvent(new FakeEvent("dragstart", { dataTransfer }));
    expect(figure.classList.contains("ed-gallery-moving")).toBe(true);
    expect(dragImage!.classList.contains("ed-gallery-drag-preview")).toBe(true);
    expect(dragImage!.querySelector("img")?.getAttribute("src")).toBe("/media/photo-1.jpg");
    expect(dragImage!.querySelector("span.ed-gallery-grip")).not.toBeNull();
  });
});

describe("Sharing › Show on", () => {
  it("shows a section added in Reading as ticked, as new sections start", () => {
    const sections = [{ path: "/blog", name: "Blog" }];
    const panel = sharing.sharingPanel({ enabled: true, placement: "title", buttons: ["copy"], hiddenSections: [], pages: true }, sections);
    // Reading adds to the same array it handed the panel, then asks it to redraw.
    sections.push({ path: "/notes", name: "Notes" });
    panel.setSections(sections);
    expect(panel.read().hiddenSections).toEqual([]);
  });
});

describe("the add-a-passkey reminder", () => {
  it("dates the reminder for an owner in the grace period, and shows an invited person one without a date", () => {
    expect(reminders.passkeyReminder("owner", "2026-12-28T09:00:00.000Z", false)).toEqual({ title: "Add a passkey by 28 Dec", audience: "owner" });
    expect(reminders.passkeyReminder("owner", null, false)).toBeNull();
    expect(reminders.passkeyReminder("editor", null, true)).toEqual({ title: "Add a passkey", audience: "other" });
  });

  it("has a button of its own that runs the same action as the Passkeys group's", () => {
    const pressed: unknown[] = [];
    const panel = reminders.passkeyReminderPanel({ title: "Add a passkey by 28 Dec", audience: "owner" }, (control) => pressed.push(control), { disabled: false }) as FakeElement;
    const control = panel.querySelector("button")!;
    expect(control.textContent).toBe("Add a passkey");
    expect(panel.querySelector("code")?.textContent).toBe("npx kaku reset-owner");
    control.click();
    expect(pressed).toEqual([control]);
  });
});

describe("the Style preview's sample photo", () => {
  const settings = (frame: string, polaroidCaption: boolean) => ({ accent: "#C2410C", photos: { fullScreen: true, frame, frameColour: "white", polaroidCaption } });
  const drawn = (frame: string, polaroidCaption = true) => style.previewPhoto(settings(frame, polaroidCaption)) as FakeElement;

  it("keeps the photo and its caption with no frame", () => {
    const figure = drawn("none");
    expect(figure.querySelector("span.ap-style-preview-picture")).not.toBeNull();
    expect(figure.querySelector("span.ap-style-preview-caption-under")?.textContent).toBe("The window at seven");
  });

  it("puts the caption in the Polaroid band only while that switch is on", () => {
    const inBand = drawn("polaroid", true);
    expect(inBand.querySelector("span.ap-style-preview-photo")?.querySelector("span.ap-style-preview-caption")).not.toBeNull();
    expect(inBand.querySelector("span.ap-style-preview-caption-under")).toBeNull();
    const under = drawn("polaroid", false);
    expect(under.querySelector("span.ap-style-preview-photo")?.querySelector("span.ap-style-preview-caption")).toBeNull();
    expect(under.querySelector("span.ap-style-preview-caption-under")?.textContent).toBe("The window at seven");
  });
});

describe("the sign-in history's Where", () => {
  it("shows the approximate place, and the network for sign-ins recorded before places were", () => {
    expect(signIns.signInPlace({ place: "London, GB", ip_prefix: "192.0.2.0/24" })).toBe("London, GB");
    expect(signIns.signInPlace({ place: "", ip_prefix: "192.0.2.0/24" })).toBe("192.0.2.0/24");
    expect(signIns.signInPlace({ place: "", ip_prefix: "" })).toBe("—");
  });
});
