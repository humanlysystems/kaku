// The admin's own save code against the real API: what two people with the same screen open do to each
// other, and what one person's saves in a row do.

import { afterEach, describe, expect, it, vi } from "vitest";
import { apiConfig, ApiError } from "#admin/api";
import { AppearanceStore } from "#admin/components/appearance-state";
import { scheduleZone } from "#admin/components/editor-schedule";
import { saveSettings } from "#admin/components/settings-save";
import { session } from "#admin/session";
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

  it("keeps a layout another person just chose with the theme it was chosen in", async () => {
    const cookie = await signedInAs("theme-over-layout@site.example", "owner");
    const other = await signedInAs("layout-chooser@site.example", "owner");
    useAdminAs(cookie);
    const store = await AppearanceStore.load();
    const { path, layout } = store.sections[0]!;
    expect(layout).toBe("year-list");
    expect((await call("/ctrl/api/appearance/layouts", { method: "PUT", cookie: other, body: { sections: [{ path, layout: "cards" }] } })).status).toBe(200);
    store.switchTheme("night");
    expect(await statusOf(store.save())).toBe(200);
    expect((await AppearanceStore.load()).sections[0]!.layout).toBe("photo-cards");
    const back = await AppearanceStore.load();
    back.switchTheme("minimal");
    expect(back.sections[0]!.layout).toBe("cards");
    expect(await statusOf(back.save())).toBe(200);
    expect((await AppearanceStore.load()).sections[0]!.layout).toBe("cards");
  });

  it("shows a theme's own choices again when the person tries another theme and comes back", async () => {
    useAdminAs(await signedInAs("theme-back-and-forth@site.example", "owner"));
    const store = await AppearanceStore.load();
    store.switchTheme("satori");
    const [first, other] = store.theme.accents;
    expect(store.appearance.accent).toBe(first!.value);
    store.appearance.accent = other!.value;
    store.sections[0]!.layout = store.theme.layouts[1]!.id;
    store.switchTheme("night");
    expect(store.appearance.accent).toBe(store.theme.accents[0]!.value);
    expect(store.sections[0]!.layout).toBe(store.theme.layouts[0]!.id);
    store.switchTheme("satori");
    expect([store.appearance.accent, store.sections[0]!.layout]).toEqual([other!.value, store.theme.layouts[1]!.id]);
  });

  it("previews the draft, in its own theme and in another, without changing it", async () => {
    useAdminAs(await signedInAs("draft-preview@site.example", "owner"));
    const store = await AppearanceStore.load();
    store.switchTheme("satori");
    await store.save();
    expect(store.previewOf("satori")).toBeNull();
    const accent = store.theme.accents[1]!.value;
    store.appearance.accent = accent;
    expect(store.previewOf("satori")!.appearance).toMatchObject({ theme: "satori", accent });
    const other = store.previewOf("night")!;
    expect(other.appearance.theme).toBe("night");
    expect(other.appearance.accent).not.toBe(accent);
    expect(other.sections[0]!.layout).toBe("photo-cards");
    expect(store.appearance).toMatchObject({ theme: "satori", accent });
    store.switchTheme("minimal");
    await store.save();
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

  it("keeps the site's time zone for publishing dates in step with Settings › General", async () => {
    const cookie = await signedInAs("zone-saver@site.example", "owner");
    const other = await signedInAs("zone-other-tab@site.example", "owner");
    useAdminAs(cookie);
    const general = async () => ((await (await call("/ctrl/api/settings", { cookie })).json()) as { settings: SettingsGroups }).settings.general;
    // Saving General here updates the zone read at sign-in, with no reload.
    session.siteTimeZone = "Europe/London";
    const shown = await general();
    await saveSettings("general", shown, { timeZone: "Pacific/Auckland" });
    expect(session.siteTimeZone).toBe("Pacific/Auckland");
    // A change made elsewhere shows when date controls next open.
    expect((await call("/ctrl/api/settings/general", { method: "PUT", cookie: other, body: { timeZone: "Asia/Tokyo", was: { timeZone: "Pacific/Auckland" } } })).status).toBe(200);
    expect(await scheduleZone()).toEqual({ zone: "Asia/Tokyo", isSite: true });
    expect(session.siteTimeZone).toBe("Asia/Tokyo");
    session.siteTimeZone = null;
  });
});
