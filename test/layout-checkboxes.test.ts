// Appearance › Layouts offers a checkbox for each detail the chosen layout can draw, and no other.

import { beforeAll, expect, it } from "vitest";
import { FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";
import { call, signedInAs } from "./helpers";

installFakeDocument();
let state: typeof import("#admin/components/appearance-state");
let tab: typeof import("#admin/components/appearance-layouts-tab");
beforeAll(async () => {
  [state, tab] = await Promise.all([import("#admin/components/appearance-state"), import("#admin/components/appearance-layouts-tab")]);
});

it("follows the chosen layout and keeps the choice behind a checkbox it leaves out", async () => {
  const cookie = await signedInAs("layout-checkboxes@site.example", "owner");
  const store = new state.AppearanceStore(await (await call("/ctrl/api/appearance", { cookie })).json());
  const drawn = tab.layoutsTab(store) as FakeElement;
  const shown = () => drawn.querySelectorAll(".ap-check-label").map((label) => label.textContent);
  const choose = (layout: string) => drawn.querySelectorAll("input").find((input) => input.value === layout)!.dispatchEvent(new FakeEvent("change"));

  expect(store.sections[0]!.layout).toBe("year-list");
  expect(shown()).toEqual(["Dates"]);
  choose("cards");
  expect(shown()).toEqual(["Cover images", "Excerpts", "Dates"]);
  choose("year-list");
  expect(shown()).toEqual(["Dates"]);
  expect(store.sections[0]).toMatchObject({ showCovers: true, showExcerpts: true });
});
