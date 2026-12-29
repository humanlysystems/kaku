// Make live is the start of later editing: the admin shows the settings and menus of the site version it
// brought back, so saving one of them never puts another back to what it was before the Make live.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { SettingsGroups } from "../src/db/settings";
import { recordRedraw, sendJob } from "../src/publisher/ops";
import type { PublicSettings } from "../src/render/input";
import { MANIFESTS } from "../themes/manifests";
import { call, interleaved, publishEntry, settleSite, signedInAs } from "./helpers";

type Fields = Record<string, unknown>;
interface Published {
  settings: PublicSettings;
  adminPath: string;
}

let cookie = "";

const read = async <T>(path: string): Promise<T> => (await (await call(`/ctrl/api${path}`, { cookie })).json()) as T;
const adminSettings = async (): Promise<SettingsGroups> => (await read<{ settings: SettingsGroups }>("/settings")).settings;

async function put(path: string, body: Fields): Promise<void> {
  const response = await call(`/ctrl/api${path}`, { method: "PUT", cookie, body });
  expect(response.status, `PUT ${path}: ${await response.clone().text()}`).toBe(200);
}

const liveVersion = async (): Promise<string> => (await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>())!.id;
const published = async (): Promise<Published> => JSON.parse((await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'settings'").first<{ value_json: string }>())!.value_json) as Published;
const publishedMenus = async (): Promise<Record<string, unknown>> => JSON.parse((await env.DB.prepare("SELECT value_json FROM published_state WHERE key = 'menus'").first<{ value_json: string }>())!.value_json) as Record<string, unknown>;

async function makeLive(id: string): Promise<void> {
  const response = await call(`/ctrl/api/site-versions/${id}/make-live`, { cookie, body: {} });
  expect(response.status, await response.clone().text()).toBe(202);
  await settleSite();
}

const section = (path: string, name: string, extra: Fields = {}): Fields => ({ path, name, description: "", type: "post", layout: "year-list", layoutOptions: {}, perPage: null, showCovers: true, showExcerpts: true, showDates: true, ...extra });

/** Everything an owner can set that a site version shows, in one of two states. */
async function setSite(state: "early" | "late"): Promise<void> {
  const early = state === "early";
  const theme = early ? "satori" : "journal";
  const manifest = MANIFESTS[theme];
  const colour = manifest.style!.palette[0]!.id;
  await put("/settings/general", { title: early ? "Early title" : "Late title", tagline: `${state} tagline`, intro: `${state} intro` });
  await put("/settings/reading", {
    postsPerPage: early ? 7 : 12,
    readingTime: early,
    sections: [section("/blog", early ? "Early blog" : "Late blog")],
    home: early ? [{ kind: "latest", section: "/blog", count: 3 }, { kind: "intro" }] : [{ kind: "intro" }],
    homeShows: { kind: "mix" },
  });
  await put("/settings/seo", { searchTitle: `${state} search title`, trainingCrawlers: early });
  await put("/settings/email", { contactForm: early });
  await put("/appearance", {
    theme,
    mode: manifest.defaultMode,
    accent: manifest.accents[early ? 0 : 1] ?? manifest.accents[0],
    headingFont: manifest.fonts.heading[0],
    bodyFont: manifest.fonts.body[0],
    footerText: `${state} footer`,
    menuPlacement: early ? "off" : "top",
    showCredit: early,
    styles: early ? { dark: { palette: { [colour]: "#1F4E5F" }, parts: { links: { colour: "#0F766E" } } }, type: { h3: { size: 21 } } } : {},
  });
  await put("/menus/header", { items: [{ label: `${state} header`, url: "/blog" }] });
  await put("/menus/footer", { items: [{ label: `${state} footer link`, url: "/blog" }] });
  // Kept by Make live as they are now, whatever the version had.
  await put("/settings/privacy", { ownText: `${state} policy text` });
  await settleSite();
}

describe("editing after Make live", () => {
  let early = "";
  let earlyPublic: Published;
  let earlyMenus: Record<string, unknown>;

  beforeAll(async () => {
    cookie = await signedInAs("restore-edit@example.com", "owner");
    await publishEntry(cookie, "post", "kept-through-restore");
    await setSite("early");
    early = await liveVersion();
    earlyPublic = await published();
    earlyMenus = await publishedMenus();
  });

  it("shows the restored settings and menus in the admin, and keeps what Make live leaves alone", async () => {
    await setSite("late");
    const before = await adminSettings();
    await makeLive(early);
    const after = await adminSettings();
    for (const group of ["general", "reading", "seo", "appearance"] as const) expect(after[group], group).toEqual(earlyPublic.settings[group]);
    // The colours are links and swatches again, to be changed further, and not only the stylesheet they make.
    expect(after.appearance.styles).toMatchObject({ dark: { parts: { links: { colour: "#0F766E" } } }, type: { h3: { size: 21 } } });
    expect(before.appearance.styles).toBeUndefined();
    expect(after.email).toEqual({ ...before.email, contactForm: true });
    expect(after.privacy).toEqual(before.privacy);
    expect(after.security).toEqual(before.security);
    expect((await read<{ menus: unknown }>("/appearance")).menus).toEqual(earlyMenus);
  });

  const edits: Record<string, () => Promise<void>> = {
    "site title": () => put("/settings/general", { title: "Edited title" }),
    "posts per page": () => put("/settings/reading", { postsPerPage: 9 }),
    "search title": () => put("/settings/seo", { searchTitle: "Edited search title" }),
    "contact form": () => put("/settings/email", { contactForm: false }),
    "footer text": () => put("/appearance", { footerText: "Edited footer" }),
    "section layout": async () => put("/appearance/layouts", { sections: [{ ...(await adminSettings()).reading.sections[0], showDates: false }] }),
    "header menu": () => put("/menus/header", { items: [{ label: "Edited", url: "/blog" }] }),
    "footer menu": () => put("/menus/footer", { items: [{ label: "Edited", url: "/blog" }] }),
    "privacy text": () => put("/settings/privacy", { ownText: "Edited policy text" }),
  };

  for (const [name, edit] of Object.entries(edits)) {
    it(`keeps the rest of the restored site when the ${name} is changed next`, async () => {
      await setSite("late");
      await makeLive(early);
      const restored = { settings: await published(), menus: await publishedMenus() };
      await edit();
      await settleSite();
      const now = { settings: await published(), menus: await publishedMenus() };
      expect(differences(restored, now).length, differences(restored, now).join(", ")).toBe(1);
    });
  }

  it("says beforehand which entries, settings and home page change, and is then what it said", async () => {
    await setSite("early");
    const target = await liveVersion();
    const page = await publishEntry(cookie, "page", "a-new-home", { title: "A new home" });
    await setSite("late");
    await put("/settings/reading", { homeShows: { kind: "page", entryId: page } });
    await settleSite();
    interface Diff { entries: { title: string; change: string }[]; menus: { location: string }[]; settings: { lines: string[]; others: string[] } }
    const diff = await read<Diff>(`/site-versions/${target}/diff`);
    expect(diff.entries).toEqual([{ path: "/a-new-home", title: "A new home", change: "goes", textFrom: null }]);
    expect(diff.menus.map(({ location }) => location)).toEqual(["header", "footer"]);
    expect(diff.settings.lines).toEqual([
      "Site title: “Late title” becomes “Early title”.",
      "Tagline: “late tagline” becomes “early tagline”.",
      "Theme: Journal becomes Satori, with the colours and fonts it had.",
      "Home page: the page “A new home” becomes your own mix of blocks.",
      "Header menu: top becomes off.",
      "Footer text: “late footer” becomes “early footer”.",
      "“Built with Kaku”: off becomes on.",
      "Posts on each page: 12 becomes 7.",
      "Reading time: off becomes on.",
      "Title in search results: “late search title” becomes “early search title”.",
      "AI companies may train on the site: off becomes on.",
      "Contact form: off becomes on.",
    ]);
    // The privacy text stays as it is now, so nothing is said about it.
    expect(diff.settings.others).toEqual(["the intro", "the sections and their layouts"]);

    await makeLive(target);
    expect((await read<{ entry: { status: string } }>(`/entries/${page}`)).entry.status).toBe("draft");
    expect((await call("/a-new-home")).status).toBe(404);
    expect(await read<Diff>(`/site-versions/${target}/diff`)).toMatchObject({ added: [], removed: [], changed: [], entries: [], menus: [], settings: { lines: [], others: [] } });
  });

  it("shows visitors and the admin the same after a new version of Kaku has drawn the site again", async () => {
    await setSite("late");
    await makeLive(early);
    const [restored, menus] = [await published(), await publishedMenus()];
    const html = await (await call("/")).text();
    const jobId = await recordRedraw(env.DB, "another-kaku");
    expect(jobId).not.toBeNull();
    await sendJob(env, jobId);
    await settleSite();
    expect((await env.DB.prepare("SELECT status FROM publish_jobs WHERE id = ?").bind(jobId).first<{ status: string }>())!.status).toBe("done");
    expect(await published()).toEqual(restored);
    expect(await publishedMenus()).toEqual(menus);
    expect((await adminSettings()).appearance).toEqual(restored.settings.appearance);
    expect(await (await call("/")).text()).toBe(html);
  });

  it("refuses a save that read the settings before Make live and stores them after it", async () => {
    await setSite("late");
    expect(await interleaved("PUT", "/settings/general", cookie, { title: "Edited title" }, () => makeLive(early))).toBe(409);
    await settleSite();
    expect((await adminSettings()).general).toEqual(earlyPublic.settings.general);
    expect((await published()).settings.general).toEqual(earlyPublic.settings.general);
  });

  it("lets Make live win over a save that lands while it is being prepared, in the admin and on the site", async () => {
    await setSite("late");
    expect(await interleaved("POST", `/site-versions/${early}/make-live`, cookie, {}, () => put("/settings/general", { title: "Edited title" }))).toBe(202);
    await settleSite();
    expect((await adminSettings()).general).toEqual(earlyPublic.settings.general);
    expect((await published()).settings.general).toEqual(earlyPublic.settings.general);
  });
});

// Before 1.1.1 Make live changed what visitors see and left the admin's own settings and menus as they were.
describe("a site that used Make live before the admin followed it", () => {
  const GROUPS = ["general", "reading", "seo", "appearance"] as const;
  let early = "";

  const adminRows = async (): Promise<Record<string, string>> => {
    const { results } = await env.DB.prepare("SELECT key, value_json AS json FROM settings UNION ALL SELECT 'menu:' || location, items_json FROM menus").all<{ key: string; json: string }>();
    return Object.fromEntries(results.map((row) => [row.key, row.json]));
  };
  /** Makes the early version live and puts the admin's rows back to what they were, as the old Make live left them. */
  async function makeLiveAsBefore(): Promise<void> {
    await setSite("late");
    const rows = await adminRows();
    await makeLive(early);
    await env.DB.batch([
      ...GROUPS.map((group) => env.DB.prepare("UPDATE settings SET value_json = ? WHERE key = ?").bind(rows[group], group)),
      ...["header", "footer"].map((location) => env.DB.prepare("UPDATE menus SET items_json = ? WHERE location = ?").bind(rows[`menu:${location}`], location)),
    ]);
  }
  async function migrate(): Promise<void> {
    const migration = env.TEST_MIGRATIONS.find((one) => one.name.startsWith("0028"))!;
    await env.DB.batch(migration.queries.map((query) => env.DB.prepare(query)));
  }
  const adminMenus = async () => (await read<{ menus: unknown }>("/appearance")).menus;

  beforeAll(async () => {
    cookie = await signedInAs("restore-migration@example.com", "owner");
    await setSite("early");
    early = await liveVersion();
  });

  it("gets the settings and menus its visitors see", async () => {
    await makeLiveAsBefore();
    const { settings } = await published();
    await migrate();
    const after = await adminSettings();
    for (const group of GROUPS) expect(after[group], group).toEqual(settings[group]);
    expect(await adminMenus()).toEqual(await publishedMenus());
  });

  it("keeps what was saved after the Make live", async () => {
    await makeLiveAsBefore();
    await put("/settings/general", { title: "Saved after" });
    await put("/menus/header", { items: [{ label: "Saved after", url: "/blog" }] });
    await settleSite();
    const before = await adminSettings();
    await migrate();
    const after = await adminSettings();
    expect(after.general).toEqual(before.general);
    expect(after.seo).toEqual((await published()).settings.seo);
    expect(await adminMenus()).toEqual(await publishedMenus());
  });

  it("leaves the theme and the sections alone when a page has a section's address now", async () => {
    await makeLiveAsBefore();
    const before = await adminSettings();
    const page = await publishEntry(cookie, "page", "taken-by-a-page");
    await env.DB.batch([
      env.DB.prepare("UPDATE path_holds SET path = '/blog' WHERE path = '/taken-by-a-page'"),
      env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) SELECT '/blog', match, owner_kind, owner_id FROM path_owners WHERE owner_id = ?").bind(page),
    ]);
    await migrate();
    const after = await adminSettings();
    expect([after.reading, after.appearance]).toEqual([before.reading, before.appearance]);
    expect(after.general).toEqual((await published()).settings.general);
    await env.DB.prepare("DELETE FROM path_owners WHERE path = '/blog'").run();
  });

  it("changes nothing on a site whose last change was a save", async () => {
    await makeLive(early);
    await setSite("late");
    const before = await adminRows();
    await migrate();
    expect(await adminRows()).toEqual(before);
  });
});

describe("what Make live checks and keeps", () => {
  beforeAll(async () => {
    cookie = await signedInAs("restore-checks@example.com", "owner");
  });

  it("brings the support button back with its page name, and leaves the services that check messages as they are", async () => {
    await put("/integrations/support", { provider: "kofi", username: "earlyname", buttonText: "Early", placement: "end-of-post", enabled: true });
    await settleSite();
    const withButton = await liveVersion();
    await put("/integrations/support", { provider: "kofi", username: "latename", buttonText: "Late", placement: "block-only", enabled: false });
    await settleSite();
    const withoutButton = await liveVersion();
    const before = (await adminSettings()).integrations;
    await makeLive(withButton);
    expect((await adminSettings()).integrations).toEqual({ ...before, support: { provider: "kofi", username: "earlyname", url: "https://ko-fi.com/earlyname", buttonText: "Early", placement: "end-of-post", enabled: true } });
    // A version without the button switches the link off and keeps it.
    await makeLive(withoutButton);
    expect((await adminSettings()).integrations.support).toMatchObject({ username: "earlyname", enabled: false });
  });

  it("refuses a version whose section address a page has now, and changes nothing", async () => {
    const { reading } = await adminSettings();
    await put("/settings/reading", { sections: [...reading.sections, section("/field-notes", "Field notes")] });
    await settleSite();
    const withSection = await liveVersion();
    await put("/settings/reading", { sections: reading.sections });
    await publishEntry(cookie, "page", "field-notes");
    await settleSite();
    const before = await adminSettings();
    const refused = await call(`/ctrl/api/site-versions/${withSection}/make-live`, { cookie, body: {} });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ step: "First give the page or post at /field-notes another address." });
    expect(await adminSettings()).toEqual(before);
  });

  it("keeps the admin at the address it has now", async () => {
    const earlier = await liveVersion();
    const { security } = await adminSettings();
    await put("/settings/security", { ...security, adminPath: "/desk" });
    await settleSite();
    const response = await call(`/desk/api/site-versions/${earlier}/make-live`, { cookie, body: {} });
    expect(response.status, await response.clone().text()).toBe(202);
    await settleSite();
    expect((await call("/desk/api/me", { cookie })).status).toBe(200);
    expect((await call("/ctrl/api/me", { cookie })).status).toBe(404);
  });
});

/** The paths of the values that differ, a list of links or sections entry by entry. */
function differences(before: unknown, after: unknown, path = ""): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
  if (!isObject(before) || !isObject(after)) return [path];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => (path.endsWith("privacy") && key === "updatedAt" ? [] : differences(before[key], after[key], `${path}/${key}`)));
}
