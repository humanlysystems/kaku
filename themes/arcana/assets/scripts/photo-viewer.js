// The full-screen photo view (MinimalLightbox and MinimalLightboxPhone mockups), shared by every
// theme. It runs only when the page's <body> has kaku-photo-viewer, which Kaku adds while Appearance ›
// Style › Photos has Full-screen view on. Clicking a photo in a post, or Enter or Space on it, opens
// it full screen, without its frame, with "3 of 8", its caption, previous and next. Arrow keys and a
// sideways swipe move between photos, Escape closes and focus goes back to the photo it came from.
// While the full-size file loads, its place shows the same sheen and spinner as a photo on the page,
// and the photo's alt text if the file fails (the image-loading house rule, photos.css).
// With reduced motion on, nothing fades. Every theme works without this script: photos stay photos.
//
// Load it with defer. The pure logic is in viewerLogic so tests can run it without a browser; when
// there is no document (a test), the logic is handed over on globalThis instead of starting.
//
// A theme folder carries a copy of this file in assets/scripts (themes/minimal/assets/scripts/
// photo-viewer.js; a test keeps the copy in step), which pages load as one of the theme's scripts.

(() => {
  /** A swipe is a mostly sideways move of at least this many pixels. */
  const SWIPE_PX = 50;

  const viewerLogic = {
    /** The index `step` places away from `index`, wrapping around at either end. */
    step(index, step, count) {
      return count === 0 ? 0 : (((index + step) % count) + count) % count;
    },
    /** "3 of 8", counting from 1. */
    counter(index, count) {
      return `${index + 1} of ${count}`;
    },
    /** The dialog's name, as a screen reader announces it. */
    label(index, count) {
      return `Photo ${index + 1} of ${count}, full screen`;
    },
    /** -1 for a swipe to the right (previous), 1 for a swipe to the left (next), 0 for anything else. */
    swipe(dx, dy) {
      if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
      return dx < 0 ? 1 : -1;
    },
    /** What a key does while the view is open: "previous", "next", "close" or null. */
    keyAction(key) {
      if (key === "ArrowLeft") return "previous";
      if (key === "ArrowRight") return "next";
      if (key === "Escape") return "close";
      return null;
    },
    /** Where Tab goes inside the view: from the last control to the first, and back with Shift. */
    trapFocus(controls, current, backwards) {
      const at = controls.indexOf(current);
      if (at === -1) return controls[0] ?? null;
      if (!backwards && at === controls.length - 1) return controls[0];
      if (backwards && at === 0) return controls[controls.length - 1];
      return null;
    },
    /**
     * Points the view's image at a photo's full-size file and puts its frame back in the loading state.
     * The photo's width and height go across, so the frame has the picture's shape before the file
     * arrives. Showing the same file again keeps it shown, since a cached file may not load anew.
     */
    startLoading(image, frame, photo) {
      const src = photo.getAttribute("src");
      for (const name of ["width", "height"]) {
        const value = photo.getAttribute(name);
        if (value) image.setAttribute(name, value);
        else image.removeAttribute(name);
      }
      image.alt = photo.alt;
      if (image.getAttribute("src") === src && image.classList.contains("loaded")) return;
      image.classList.remove("loaded");
      // Before the file arrives only its width shapes the frame, so the frame gets the width that fits
      // the photo's shape in the view's height, or its own size if smaller; photos.css caps it at the column.
      const [width, height] = ["width", "height"].map((name) => Number(photo.getAttribute(name)));
      if (width > 0 && height > 0) frame.style.setProperty("--kaku-viewer-fit", `min(${width}px, calc(var(--kaku-viewer-room) * ${width / height}))`);
      else frame.style.removeProperty("--kaku-viewer-fit");
      image.style.height = "";
      frame.removeAttribute("data-failed");
      image.setAttribute("src", src);
    },
  };

  if (typeof document === "undefined") {
    globalThis.kakuPhotoViewerLogic = viewerLogic;
    return;
  }
  if (!document.body.classList.contains("kaku-photo-viewer")) return;

  /** Photos in the text and in galleries, in page order. Covers are left out: they are not in these blocks. */
  const photos = Array.from(document.querySelectorAll(".photo-block img, .gallery-item img"));
  if (photos.length === 0) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const element = (tag, attributes = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const icon = (path) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [name, value] of Object.entries({ width: "22", height: "22", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "aria-hidden": "true" })) svg.setAttribute(name, value);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", path);
    svg.append(line);
    return svg;
  };

  const count = element("p", { class: "kaku-viewer-count", "aria-live": "polite" });
  const close = element("button", { type: "button", class: "kaku-viewer-button", "aria-label": "Close full-screen view" }, [icon("M6 6l12 12M18 6 6 18")]);
  const previous = element("button", { type: "button", class: "kaku-viewer-button", "aria-label": "Previous photo" }, [icon("m15 5-7 7 7 7")]);
  const next = element("button", { type: "button", class: "kaku-viewer-button", "aria-label": "Next photo" }, [icon("m9 5 7 7-7 7")]);
  const image = element("img", { class: "kaku-viewer-image", alt: "" });
  const frame = element("span", { class: "kaku-viewer-frame" }, [image]);
  image.addEventListener("load", () => image.classList.add("loaded"));
  // A failed file leaves its frame holding the photo's alt text instead of the browser's icon. WebKit
  // draws a failed picture square, so the height is set from the drawn width to keep the frame's shape.
  image.addEventListener("error", () => {
    frame.setAttribute("data-failed", image.alt);
    const [width, height] = ["width", "height"].map((name) => Number(image.getAttribute(name)));
    if (width > 0 && height > 0) image.style.height = `${(image.getBoundingClientRect().width * height) / width}px`;
  });
  const caption = element("figcaption", { class: "kaku-viewer-caption" });
  // One flat row of parts, in focus order, so the stylesheet can set them out for a desktop (count and
  // close above, previous and next beside the photo) and a phone (previous, count and next below it).
  const dialog = element("dialog", { class: "kaku-viewer", "aria-modal": "true" }, [count, close, previous, element("figure", { class: "kaku-viewer-figure" }, [frame, caption]), next]);
  document.body.append(dialog);
  const controls = photos.length > 1 ? [close, previous, next] : [close];
  previous.hidden = next.hidden = photos.length < 2;

  let current = 0;
  let opener = null;

  function show(index) {
    current = index;
    const photo = photos[index];
    // The file itself, at full size, rather than the sized copy the page chose.
    viewerLogic.startLoading(image, frame, photo);
    const text = photo.closest("figure")?.querySelector("figcaption")?.textContent?.trim() ?? "";
    caption.textContent = text;
    caption.hidden = !text;
    count.textContent = viewerLogic.counter(index, photos.length);
    dialog.setAttribute("aria-label", viewerLogic.label(index, photos.length));
    dialog.classList.toggle("kaku-viewer-still", reducedMotion.matches);
  }

  function open(index) {
    opener = photos[index];
    show(index);
    dialog.showModal();
    close.focus();
  }

  function shut() {
    dialog.close();
  }

  dialog.addEventListener("close", () => opener?.focus());
  close.addEventListener("click", shut);
  previous.addEventListener("click", () => show(viewerLogic.step(current, -1, photos.length)));
  next.addEventListener("click", () => show(viewerLogic.step(current, 1, photos.length)));
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      const target = viewerLogic.trapFocus(controls, document.activeElement, event.shiftKey);
      if (target) {
        event.preventDefault();
        target.focus();
      }
      return;
    }
    const action = viewerLogic.keyAction(event.key);
    if (!action) return;
    event.preventDefault();
    if (action === "close") shut();
    else show(viewerLogic.step(current, action === "next" ? 1 : -1, photos.length));
  });

  let start = null;
  dialog.addEventListener("pointerdown", (event) => (start = { x: event.clientX, y: event.clientY }));
  dialog.addEventListener("pointerup", (event) => {
    if (!start || photos.length < 2) return;
    const direction = viewerLogic.swipe(event.clientX - start.x, event.clientY - start.y);
    start = null;
    if (direction) show(viewerLogic.step(current, direction, photos.length));
  });

  photos.forEach((photo, index) => {
    photo.tabIndex = 0;
    photo.setAttribute("role", "button");
    photo.setAttribute("aria-haspopup", "dialog");
    photo.setAttribute("aria-label", `${photo.alt ? `${photo.alt}. ` : ""}Open full screen`);
    photo.classList.add("kaku-viewer-opens");
    photo.addEventListener("click", () => open(index));
    photo.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(index);
    });
  });
})();
