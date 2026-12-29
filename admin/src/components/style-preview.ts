// The site's own pages beside the Style controls. The server draws a page once; every change after that
// is painted here with the stylesheet the site would get (src/render/style-variables.ts), so nothing goes
// over the network while a colour is dragged.

import { isKakuFont, KAKU_FONTS } from "../../../src/fonts/catalogue";
import { fontFaces, fontFamiliesOf, styleClasses, styleVariables } from "../../../src/render/style-variables";
import { api } from "../api";
import { h } from "../dom";
import { watchFrame } from "../idle";
import { frameAddress, sendUnsavedChanges } from "./appearance-preview-draft";
import { uploadedFaces } from "./appearance-fonts";
import type { AppearanceSettings } from "./appearance-state";
import type { Part, StyleEditor } from "./style-editor";
import { choice, isNarrow, styled } from "./style-view";
import { errorMessage, notice, toast } from "./ui";

const DESKTOP_WIDTH = 1040;
const PHONE_WIDTH = 390;
const LIT_FOR_MS = 2200;
/** A finger that moves further than this scrolls the page instead of picking a part. */
const TAP_REACH_PX = 10;
const MARKS = "[data-lit]{outline:2px solid #2563EB!important;outline-offset:4px;border-radius:2px}[data-near]{outline:1.5px dashed #2563EB!important;outline-offset:3px}";

export interface StylePreview {
  element: HTMLElement;
  paint: () => void;
  fit: () => void;
  lightUp: (parts: readonly Part[]) => void;
  leave: () => void;
}

interface Sheets {
  faces: CSSStyleSheet;
  draft: CSSStyleSheet;
}

/** The page's own settings stylesheet, which the draft's takes the place of: the last one it links. */
const settingsLink = (page: Document): HTMLLinkElement | undefined => [...page.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].at(-1);

/** Adds the sheets the draft is painted with. A constructed sheet belongs to the document whose window made it. */
function addSheets(page: Document): Sheets {
  const { CSSStyleSheet: Sheet } = page.defaultView as Window & typeof globalThis;
  const [faces, draft, marks] = [new Sheet(), new Sheet(), new Sheet()];
  marks.replaceSync(MARKS);
  page.adoptedStyleSheets = [faces, draft, marks];
  return { faces, draft };
}

const depthOf = (element: Element | null): number => (element ? 1 + depthOf(element.parentElement) : 0);

export function stylePreview(editor: StyleEditor, pick: (part: Part) => void): StylePreview {
  const frame = h("iframe", { class: "st-site", title: "Preview of your site", sandbox: "allow-same-origin" });
  const overlay = h("div", { class: "st-overlay", hidden: true });
  const shell = h("div", { class: "st-shell" }, frame, overlay);
  let width: "desktop" | "phone" = "desktop";
  let scale = 1;
  let isPicking = false;
  let isComparing = false;
  let isLeft = false;
  let sheets: Sheets | null = null;
  let paintedFaces = "";
  let nextPaint = 0;
  const optionsNow = () => JSON.stringify(editor.store.appearance.themeOptions ?? {});
  let drawnOptions = optionsNow();

  /** The page in the frame, or null while it loads or after a link led off the site. */
  const page = (): Document | null => {
    try {
      return frame.contentDocument;
    } catch {
      return null;
    }
  };

  const facesOf = (settings: AppearanceSettings) =>
    fontFamiliesOf(settings).flatMap((family) => {
      const upload = editor.store.fonts.find((font) => font.family === family);
      if (upload) return uploadedFaces(upload);
      return isKakuFont(family) ? (KAKU_FONTS[family] ?? []).map((face) => ({ family, ...face })) : [];
    });

  function paintNow(): void {
    const shown = page();
    if (!shown?.body || !sheets) return;
    const settings = isComparing ? editor.asTheAuthorMadeIt() : editor.store.appearance;
    // Apart from the rest, because a font rule that is written again loads its font again.
    const faces = fontFaces(facesOf(settings));
    if (faces !== paintedFaces) sheets.faces.replaceSync(faces);
    paintedFaces = faces;
    sheets.draft.replaceSync(styleVariables({ ...settings, mode: editor.mode }, editor.theme));
    const { documentElement: root, body } = shown;
    Object.assign(root.dataset, { mode: editor.mode, textSize: settings.textSize });
    root.toggleAttribute("data-rounded", settings.roundedImages);
    body.classList.remove(...[...body.classList].filter((name) => /^kaku-(frame-|caption-band|photo-viewer|text-justify)/.test(name)));
    body.classList.add(...styleClasses(settings));
  }
  /** Several changes in one frame of the screen are painted once. */
  const paint = () => {
    // Templates read the theme's own options, so only the server can draw a change of one.
    if (optionsNow() !== drawnOptions) void open();
    cancelAnimationFrame(nextPaint);
    nextPaint = requestAnimationFrame(paintNow);
  };

  function fit(): void {
    const room = shell.clientWidth;
    if (!room) return;
    const wide = width === "desktop" && !isNarrow() ? Math.max(room, DESKTOP_WIDTH) : Math.min(PHONE_WIDTH, room);
    scale = Math.min(1, room / wide);
    const place = { width: `${wide}px`, height: `${shell.clientHeight / scale}px`, transform: `scale(${scale})`, left: `${(room - wide * scale) / 2}px` };
    styled(frame, place);
    styled(overlay, place);
  }
  const sizes = new ResizeObserver(fit);
  sizes.observe(shell);

  const seen = (part: Part): HTMLElement[] => [...(page()?.querySelectorAll<HTMLElement>(part.selectors.join(",")) ?? [])].filter((element) => element.getClientRects().length > 0);

  function lightUp(parts: readonly Part[]): void {
    const found = parts.flatMap(seen);
    page()?.querySelectorAll<HTMLElement>("[data-lit]").forEach((element) => delete element.dataset.lit);
    if (!found.length) return void toast("Nothing on this page uses it. Follow a link in the preview to another page and try again.");
    for (const element of found) element.dataset.lit = "";
    const view = frame.contentWindow!;
    const { top, height } = found[0]!.getBoundingClientRect();
    view.scrollTo({ top: view.scrollY + top - (view.innerHeight - height) / 2, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setTimeout(() => found.forEach((element) => delete element.dataset.lit), LIT_FOR_MS);
  }

  /* Click to edit. Safari runs no listeners inside a sandboxed frame, so a layer over it takes the pointer. */

  /** The innermost part under a point of the layer, and its element. Empty ground is the page itself. */
  function partAt(event: MouseEvent): { part: Part; element: Element } | null {
    const box = overlay.getBoundingClientRect();
    const target = page()?.elementFromPoint((event.clientX - box.left) / scale, (event.clientY - box.top) / scale);
    if (!target) return null;
    const found = editor.parts.flatMap((part) => {
      const element = part.id === "page" ? null : target.closest(part.selectors.join(","));
      return element ? [{ part, element }] : [];
    });
    found.sort((a, b) => depthOf(b.element) - depthOf(a.element) || Number(b.part.property === "color") - Number(a.part.property === "color"));
    const ground = editor.parts.find(({ id }) => id === "page");
    return found[0] ?? (ground && page() ? { part: ground, element: page()!.body } : null);
  }
  const forgetNear = () => page()?.querySelectorAll<HTMLElement>("[data-near]").forEach((element) => delete element.dataset.near);
  let touch: { x: number; y: number; isScroll: boolean } | null = null;
  overlay.addEventListener("wheel", (event) => {
    event.preventDefault();
    frame.contentWindow?.scrollBy(event.deltaX / scale, event.deltaY / scale);
  }, { passive: false });
  overlay.addEventListener("pointerdown", (event) => {
    touch = event.pointerType === "mouse" ? null : { x: event.clientX, y: event.clientY, isScroll: false };
    if (touch) overlay.setPointerCapture(event.pointerId);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (touch) {
      touch.isScroll ||= Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > TAP_REACH_PX;
      if (!touch.isScroll) return;
      frame.contentWindow?.scrollBy(0, (touch.y - event.clientY) / scale);
      Object.assign(touch, { x: event.clientX, y: event.clientY });
      return;
    }
    forgetNear();
    (partAt(event)?.element as HTMLElement | undefined)?.setAttribute("data-near", "");
  });
  overlay.addEventListener("pointerleave", forgetNear);
  overlay.addEventListener("click", (event) => {
    if (touch?.isScroll) return;
    const found = partAt(event);
    forgetNear();
    if (found) pick(found.part);
  });

  const stopWatching = watchFrame(frame);
  frame.addEventListener("load", () => {
    const shown = page();
    sheets = null;
    paintedFaces = "";
    // An empty frame loads too, and a page that is not the site's has nothing to paint.
    const own = shown && settingsLink(shown);
    if (!shown || !own || !shown.documentElement.dataset.theme) return;
    sheets = addSheets(shown);
    paintNow();
    own.disabled = true;
    fit();
  });

  const startPage = async (): Promise<string> => (await api.get<{ pages: { path: string; newestPost?: boolean }[] }>("/appearance/preview-pages")).pages.find((one) => one.newestPost)?.path ?? "/";
  /** The site page on show, without the look its address starts with. */
  const shownPage = (): string | null => page()?.location.pathname.replace(/^.*\/theme-preview\/[^/]+/, "") ?? null;
  /** Has the server draw a page. A slower answer to an earlier call is dropped. */
  let opening = 0;
  async function open(): Promise<void> {
    const mine = ++opening;
    drawnOptions = optionsNow();
    try {
      const [look, path] = await Promise.all([sendUnsavedChanges(editor.theme.name), sheets ? (shownPage() ?? startPage()) : startPage()]);
      if (!isLeft && mine === opening) frame.src = frameAddress(look, path || "/");
    } catch (error) {
      if (!isLeft) shell.replaceWith(notice(errorMessage(error), "danger", "warning"));
    }
  }
  void open();

  const toggle = (label: string, press: () => boolean): HTMLButtonElement => {
    const button: HTMLButtonElement = h("button", { type: "button", class: "st-toggle", "aria-pressed": "false", onclick: () => button.setAttribute("aria-pressed", String(press())) }, label);
    return button;
  };
  const compare = toggle("Show original", () => {
    isComparing = !isComparing;
    paint();
    return isComparing;
  });
  const pickPart = toggle("Click to edit", () => {
    isPicking = !isPicking;
    overlay.hidden = !isPicking;
    forgetNear();
    return isPicking;
  });
  const widths = choice("Preview width", "desktop", [{ value: "desktop", label: "Desktop" }, { value: "phone", label: "Phone" }], (value) => {
    width = value;
    fit();
  });
  return {
    element: h("aside", { class: "st-side", "aria-label": "Preview" }, h("div", { class: "st-bar" }, widths, h("span", {}, compare, editor.style ? pickPart : null)), shell, h("p", { class: "ap-note" }, "Your own pages. Nobody else sees these changes until you save.")),
    paint,
    fit,
    lightUp,
    leave: () => {
      isLeft = true;
      cancelAnimationFrame(nextPaint);
      sizes.disconnect();
      stopWatching();
    },
  };
}
