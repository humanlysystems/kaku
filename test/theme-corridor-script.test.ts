// Runs Corridor's script against a small stand-in page, because the Workers runtime the tests run in has
// no DOM. The stand-in holds one home page block with three slides and counts the slide timer's ticks.

import { afterEach, describe, expect, it, vi } from "vitest";

type Handler = (event: { target?: unknown; relatedTarget?: unknown }) => void;

function element(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, Handler[]>();
  const classes = new Set<string>();
  return {
    inert: false,
    hidden: true,
    textContent: "",
    attributes: new Map<string, string>(),
    classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name), contains: (name: string) => classes.has(name) },
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    },
    addEventListener: (type: string, handler: Handler) => listeners.set(type, [...(listeners.get(type) ?? []), handler]),
    fire: (type: string, event: { target?: unknown; relatedTarget?: unknown } = {}) => listeners.get(type)?.forEach((handler) => handler(event)),
    ...extra,
  };
}

function stagePage() {
  const slides = [element(), element(), element()];
  const count = element();
  const nextButton = { closest: () => ({ dataset: { step: "1" } }) };
  const controls = element({ querySelector: () => count });
  const prose = element({ querySelectorAll: () => slides });
  const block = element({
    querySelector: (selector: string) => (selector === ".prose" ? prose : selector === ".slide-controls" ? controls : selector === ".prose > .gallery" ? {} : null),
    matches: () => false,
    contains: () => false,
  });
  let tick: (() => void) | null = null;
  const timers = { started: 0 };
  const window = {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    setInterval: (callback: () => void) => {
      tick = callback;
      timers.started++;
      return timers.started;
    },
    clearInterval: () => {
      tick = null;
    },
    setTimeout: (callback: () => void) => callback(),
    addEventListener: () => undefined,
  };
  const document = { readyState: "complete", activeElement: null, querySelector: () => null, querySelectorAll: () => [block] };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const current = () => slides.findIndex((slide) => slide.classList.contains("current"));
  return { slides, block, controls, count, nextButton, timers, current, tick: () => tick?.() };
}

describe("Corridor's slide script", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("steps on its own until someone steps by hand, and then stays stopped for the visit", async () => {
    const page = stagePage();
    // A fresh copy of the script runs against this stage even when the test runs again in the same worker.
    vi.resetModules();
    await import("../themes/corridor/assets/scripts/corridor.js");
    expect(page.current()).toBe(0);
    expect(page.controls.hidden).toBe(false);
    page.tick();
    expect(page.current()).toBe(1);
    expect(page.count.attributes.get("aria-live")).toBe("off");

    page.controls.fire("click", { target: page.nextButton });
    expect(page.current()).toBe(2);
    expect(page.count.textContent).toBe("3 of 3");
    expect(page.count.attributes.get("aria-live")).toBe("polite");

    // Leaving the slides with the pointer or with focus no longer starts the timer again.
    const startedBefore = page.timers.started;
    page.block.fire("pointerleave");
    page.block.fire("focusout", { relatedTarget: null });
    expect(page.timers.started).toBe(startedBefore);
    page.tick();
    expect(page.current()).toBe(2);
    // A slide out of view stays inert, so Tab and screen readers reach only the one shown.
    expect(page.slides.map((slide) => slide.inert)).toEqual([true, true, false]);
  });
});
