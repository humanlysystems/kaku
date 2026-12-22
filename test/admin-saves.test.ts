// The admin's own save code against the real API: what two people with the same screen open do to each
// other, and what one person's saves in a row do.

import { afterEach, describe, expect, it, vi } from "vitest";
import { apiConfig, ApiError } from "#admin/api";
import { AppearanceStore } from "#admin/components/appearance-state";
import { saveSettings } from "#admin/components/settings-save";
import type { SettingsGroups } from "../src/db/settings";
import { call, signedInAs } from "./helpers";

/** Sends the admin's requests to the Worker as the person this cookie belongs to. */
function useAdminAs(cookie: string): void {
  apiConfig.base = "/ctrl/api";
  vi.stubGlobal("fetch", (path: string, init: { method: string; body?: string }) => call(path, { method: init.method, cookie, ...(init.body ? { body: JSON.parse(init.body) as unknown } : {}) }));
}

const statusOf = (saving: Promise<unknown>): Promise<number> => saving.then(() => 200, (error: unknown) => (error instanceof ApiError ? error.status : 0));

afterEach(() => vi.unstubAllGlobals());

describe("saving from the admin", () => {
  it("does not undo another person's change with the second save from an older screen", async () => {
    const cookie = await signedInAs("two-saves@site.example", "owner");
    const other = await signedInAs("changes-between@site.example", "owner");
    const read = async () => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.email;
    const shown = await read();
    // What the switches on the screen hold; a save does not redraw them.
    const screen = { ...shown };
    expect((await call("/ctrl/api/settings/email", { method: "PUT", cookie: other, body: { contactForm: !shown.contactForm } })).status).toBe(200);
    useAdminAs(cookie);
    screen.translateMessages = !screen.translateMessages;
    expect(await statusOf(saveSettings("email", shown, screen))).toBe(200);
    screen.translateMessages = !screen.translateMessages;
    expect(await statusOf(saveSettings("email", shown, screen))).toBe(200);
    expect((await read()).contactForm).toBe(!screen.contactForm);
  });

  it("saves on after a theme that has the same layout without its options", async () => {
    useAdminAs(await signedInAs("same-layout@site.example", "owner"));
    const store = await AppearanceStore.load();
    store.switchTheme("iki");
    Object.assign(store.sections[0]!, { layout: "alternating", layoutOptions: { imageSide: "left" } });
    expect(await statusOf(store.save())).toBe(200);
    store.switchTheme("ma");
    expect(await statusOf(store.save())).toBe(200);
    expect(store.dirty()).toBe(false);
    store.switchTheme("minimal");
    Object.assign(store.sections[0]!, { layout: "year-list", layoutOptions: {} });
    expect(await statusOf(store.save())).toBe(200);
  });

  it("refuses a theme switch that would replace a layout another person just chose", async () => {
    const cookie = await signedInAs("theme-over-layout@site.example", "owner");
    const other = await signedInAs("layout-chooser@site.example", "owner");
    useAdminAs(cookie);
    const store = await AppearanceStore.load();
    const { path, layout } = store.sections[0]!;
    expect(layout).toBe("year-list");
    expect((await call("/ctrl/api/appearance/layouts", { method: "PUT", cookie: other, body: { sections: [{ path, layout: "cards" }] } })).status).toBe(200);
    store.switchTheme("night");
    expect(await statusOf(store.save())).toBe(409);
    expect((await AppearanceStore.load()).sections[0]!.layout).toBe("photo-cards");
    const back = await AppearanceStore.load();
    back.switchTheme("minimal");
    expect(await statusOf(back.save())).toBe(200);
  });

  it("saves a layout after a theme switch, and one picked together with it", async () => {
    const cookie = await signedInAs("theme-then-layout@site.example", "owner");
    useAdminAs(cookie);
    const store = await AppearanceStore.load();
    const pick = () => {
      const section = store.sections[0]!;
      const layout = store.theme.layouts.find((item) => item.id !== section.layout)!;
      Object.assign(section, { layout: layout.id, layoutOptions: {} });
      return layout.id;
    };
    const stored = async () => (await AppearanceStore.load()).sections[0]!.layout;
    for (const theme of ["night", "iki", "ma", "satori", "minimal"] as const) {
      store.switchTheme(theme);
      const together = pick();
      expect(await statusOf(store.save())).toBe(200);
      expect(await stored()).toBe(together);
      const after = pick();
      expect(await statusOf(store.save())).toBe(200);
      expect(await stored()).toBe(after);
      expect(store.dirty()).toBe(false);
    }
  });
});
