// Corridor's script. On a wall page it turns the mouse wheel and the arrow keys into sideways movement
// and fills the progress bar along the bottom; on the home page it steps through the slides. Every
// page works without it: the wall still scrolls sideways with a trackpad or the scroll bar's keys, and
// the home page shows its first photo.

(() => {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const wide = window.matchMedia("(min-width: 901px)");
  const SLIDE_SECONDS = 6;

  function setUpWall(wall) {
    const progress = document.createElement("div");
    progress.className = "wall-progress";
    progress.setAttribute("aria-hidden", "true");
    progress.append(document.createElement("span"));
    document.body.append(progress);
    wall.tabIndex = 0;
    wall.setAttribute("aria-label", "Photos, scrolling sideways");
    const showProgress = () => {
      const room = wall.scrollWidth - wall.clientWidth;
      progress.firstChild.style.width = `${room > 0 ? (wall.scrollLeft / room) * 100 : 0}%`;
    };
    wall.addEventListener("wheel", (event) => {
      // Some browsers count a wheel turn in lines or pages rather than pixels.
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? wall.clientWidth : 1;
      // A trackpad already moves sideways; only an upright wheel turn is turned into sideways movement.
      if (!wide.matches || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      wall.scrollBy({ left: event.deltaY * unit });
    }, { passive: false });
    wall.addEventListener("keydown", (event) => {
      const steps = { ArrowRight: 1, ArrowDown: 1, PageDown: 2, ArrowLeft: -1, ArrowUp: -1, PageUp: -2 };
      const step = steps[event.key];
      if (!wide.matches || !step || event.target !== wall) return;
      event.preventDefault();
      wall.scrollBy({ left: step * wall.clientWidth * 0.45, behavior: reducedMotion.matches ? "auto" : "smooth" });
    });
    wall.addEventListener("scroll", showProgress, { passive: true });
    window.addEventListener("resize", showProgress);
    showProgress();
  }

  function setUpSlides(block) {
    const prose = block.querySelector(".prose");
    const slides = Array.from(prose.querySelectorAll(":scope > .gallery > .gallery-item"));
    const controls = block.querySelector(".slide-controls");
    if (slides.length === 0 || !controls) return;
    const count = controls.querySelector(".slide-count");
    let index = 0;
    let timer = null;
    // Stepping by hand stops the slides for the rest of the visit, so there is a way to stop them for good.
    let steppedByHand = false;
    const show = (next) => {
      // A slide out of view is inert, so neither a screen reader nor Tab reaches its photo.
      slides[index].classList.remove("current");
      slides[index].inert = true;
      index = (next + slides.length) % slides.length;
      slides[index].classList.add("current");
      slides[index].inert = false;
      if (count) count.textContent = `${index + 1} of ${slides.length}`;
    };
    // The count is read out only while someone steps through by hand, not on every automatic change.
    const announce = (on) => { if (count) count.setAttribute("aria-live", on ? "polite" : "off"); };
    const stop = () => { window.clearInterval(timer); timer = null; announce(true); };
    const start = () => {
      if (steppedByHand || reducedMotion.matches || timer || slides.length < 2 || block.matches(":hover") || block.contains(document.activeElement)) return;
      timer = window.setInterval(() => show(index + 1), SLIDE_SECONDS * 1000);
      announce(false);
    };
    slides.forEach((slide) => { slide.inert = true; });
    prose.classList.add("slides-on");
    show(0);
    if (slides.length > 1) controls.hidden = false;
    controls.addEventListener("click", (event) => {
      const button = event.target.closest("[data-step]");
      if (!button) return;
      steppedByHand = true;
      stop();
      show(index + Number(button.dataset.step));
    });
    block.addEventListener("pointerenter", stop);
    block.addEventListener("pointerleave", () => window.setTimeout(start));
    block.addEventListener("focusin", stop);
    const motionChanged = () => (reducedMotion.matches ? stop() : start());
    // Safari before 14 has only the older addListener.
    if (reducedMotion.addEventListener) reducedMotion.addEventListener("change", motionChanged);
    else reducedMotion.addListener(motionChanged);
    // Moving focus out of the slides starts them again; moving it between the two buttons does not.
    block.addEventListener("focusout", (event) => { if (!block.contains(event.relatedTarget)) window.setTimeout(start); });
    start();
  }

  function setUp() {
    // Found without :has(), so a browser that lacks it still gets the wheel and keys.
    const wall = document.querySelector(".page-entry .prose > .gallery")?.closest("main");
    if (wall) setUpWall(wall);
    document.querySelectorAll(".page-block").forEach((block) => { if (block.querySelector(".prose > .gallery")) setUpSlides(block); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setUp);
  else setUp();
})();
