import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { recordMonthlySeoScore } from "../src/api/dashboard";
import { servedPaths } from "../src/publisher/serve";
import { versionListKey } from "../src/publisher/version";
import { call, holdPublisher, publishEntry, settleSite, signedInAs } from "./helpers";

interface SeoCheck {
  id: string;
  failing: number;
  checked: number;
  first: { id: string; title: string } | null;
}

interface Dashboard {
  period: string;
  counts: { keys: string[]; published: { total: number; series: number[] }; messages: object | null; comments: { waiting: number } | null };
  monthly: { keys: string[]; byKind: Record<string, number[]> };
  content: Record<string, number>;
  seo: { score: number; previousScore: number | null; checks: SeoCheck[] } | null;
  activity: { action: string; name: string | null; entryTitle: string | null }[] | null;
  drafts: { id: string }[];
  failedUpdates: number;
  waitingUpdates: number;
  lastFailure: { error: string; kind: string; entry: { id: string; type: string; title: string } | null; visitorsSee: { publishedAt: string; firstVersion: number } | null } | null;
}

const dashboard = async (cookie: string, period = ""): Promise<Dashboard> => (await (await call(`/ctrl/api/dashboard${period ? `?period=${period}` : ""}`, { cookie })).json()) as Dashboard;
const check = (data: Dashboard, id: string): SeoCheck => data.seo!.checks.find((one) => one.id === id)!;

/** Publishes an entry again and leaves that update as one the Publisher gave up on. */
async function failNextUpdate(cookie: string, id: string): Promise<void> {
  const releasePublisher = await holdPublisher();
  const { entry } = (await (await call(`/ctrl/api/entries/${id}`, { cookie })).json()) as { entry: { version: number } };
  expect((await call(`/ctrl/api/entries/${id}/publish`, { cookie, body: { version: entry.version } })).status).toBe(200);
  await env.DB.prepare("UPDATE publish_jobs SET status = 'failed', attempts = 3, error = 'R2 did not answer.' WHERE status IN ('waiting', 'building')").run();
  await releasePublisher();
}

// Publishing waits its full time for the held Publisher, so these take longer than the default limit allows for.
describe("an update that failed", { timeout: 15_000 }, () => {
  let owner: string;
  let post: string;

  beforeEach(async () => {
    owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    post = await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`);
    await settleSite();
  });

  it("names the post and the copy visitors still see, and Retry now publishes it", async () => {
    expect((await dashboard(owner)).lastFailure).toBeNull();
    await failNextUpdate(owner, post);

    const failed = await dashboard(owner);
    expect(failed.failedUpdates).toBe(1);
    expect(failed.waitingUpdates).toBe(0);
    expect(failed.lastFailure).toMatchObject({ error: "R2 did not answer.", kind: "publish", entry: { id: post, type: "post" } });
    expect(failed.lastFailure?.visitorsSee?.firstVersion).toBeGreaterThan(0);
    expect(check(failed, "files").failing).toBe(1);

    expect((await call("/ctrl/api/dashboard/retry", { method: "POST", cookie: owner })).status).toBe(202);
    await settleSite();
    const settled = await dashboard(owner);
    expect(settled.lastFailure).toBeNull();
    expect(check(settled, "files").failing).toBe(0);
    expect((await call("/ctrl/api/dashboard/retry", { method: "POST", cookie: owner })).status).toBe(409);
  });

  it("is forgotten once a newer site version includes it", async () => {
    await failNextUpdate(owner, post);
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`);
    await settleSite();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE status = 'failed' AND entry_id = ?").bind(post).first()).toEqual({ n: 1 });
    expect((await dashboard(owner)).lastFailure).toBeNull();
  });

  it("does not tell an author whose post it was", async () => {
    await failNextUpdate(owner, post);
    const author = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "author");
    const seen = await dashboard(author);
    expect(seen.failedUpdates).toBe(1);
    expect(seen.lastFailure).toMatchObject({ entry: null, visitorsSee: null });
    await env.DB.prepare("DELETE FROM publish_jobs WHERE status = 'failed'").run();
  });
});

describe("the dashboard's charts and checks", () => {
  it("counts what was published in each day or month of the chosen period", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const before = await dashboard(owner, "7d");
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`);
    await publishEntry(owner, "page", `dash-${crypto.randomUUID()}`);
    const week = await dashboard(owner, "7d");
    expect(week.counts.keys).toHaveLength(7);
    expect(week.counts.published.total).toBe(before.counts.published.total + 2);
    expect(week.counts.published.series.at(-1)).toBe(before.counts.published.series.at(-1)! + 2);
    expect((await dashboard(owner, "30d")).counts.keys).toHaveLength(30);
    const year = await dashboard(owner, "nonsense");
    expect(year.period).toBe("12m");
    expect(year.counts.keys).toHaveLength(12);
    expect(year.monthly.byKind.page!.at(-1)).toBeGreaterThanOrEqual(1);
    expect(year.content.post).toBeGreaterThanOrEqual(1);
  });

  it("checks descriptions, long and shared titles, and whether search engines may index the site", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const long = `A title that runs on and on well past the sixty characters ${crypto.randomUUID()}`;
    const plain = await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { title: long });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { title: "Shared title" });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { title: "Shared title" });
    const data = await dashboard(owner);
    expect(check(data, "description").failing).toBeGreaterThanOrEqual(3);
    expect(check(data, "longTitles").first?.id).toBe(plain);
    expect(check(data, "duplicateTitles").failing).toBeGreaterThanOrEqual(2);
    expect(check(data, "indexable").failing).toBe(0);
    expect(data.seo!.score).toBeGreaterThan(0);
    expect(data.seo!.score).toBeLessThan(100);

    const seo = ((await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { settings: { seo: object } }).settings.seo;
    expect((await call("/ctrl/api/settings/seo", { method: "PUT", cookie: owner, body: { ...seo, noindex: true } })).status).toBe(200);
    const hidden = await dashboard(owner);
    expect(check(hidden, "indexable").failing).toBe(1);
    expect(hidden.seo!.score).toBeLessThan(data.seo!.score);
    expect((await call("/ctrl/api/settings/seo", { method: "PUT", cookie: owner, body: { ...seo, noindex: false } })).status).toBe(200);
  });

  it("counts a preview description as a description, and a Photo post's first photo as its social image", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const failing = async (id: string) => check(await dashboard(owner), id).failing;
    const before = [await failing("description"), await failing("socialImage")];
    const photo = (src: string) => JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src, alt: "Boats", caption: "" } }] });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { preview_description: "Boats at dawn.", body_json: photo("/media/library/boats.jpg"), fields: { format: "photo" } });
    expect([await failing("description"), await failing("socialImage")]).toEqual(before);
    // The same body in a standard post, and a Photo post whose picture is on another site, have no image to share.
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: photo("/media/library/boats.jpg") });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: photo("https://elsewhere.example/boats.jpg"), fields: { format: "photo" } });
    expect([await failing("description"), await failing("socialImage")]).toEqual([before[0]! + 2, before[1]! + 2]);
  });

  it("finds links to a page that is no longer published, and only whole addresses", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const slug = `gone-${crypto.randomUUID().slice(0, 8)}`;
    const page = await publishEntry(owner, "page", slug);
    const link = (href: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href } }] }] }] });
    const linking = await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { title: "Links away", body_json: link(`/${slug}`) });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: link(`/${slug}-other`) });
    expect(check(await dashboard(owner), "goneLinks").failing).toBe(0);

    const { entry } = (await (await call(`/ctrl/api/entries/${page}`, { cookie: owner })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${page}/unpublish`, { cookie: owner, body: { version: entry.version } })).status).toBe(200);
    // The queue may have built the site with the page already; the check goes by what visitors still get.
    await settleSite();
    const gone = check(await dashboard(owner), "goneLinks");
    expect(gone.failing).toBe(1);
    expect(gone.first).toMatchObject({ id: linking, title: "Links away" });

    // A note has no title, so its text names it.
    const { id: note } = (await (await call("/ctrl/api/entries", { cookie: owner, body: { type: "note" } })).json()) as { id: string };
    const saved = (await (await call(`/ctrl/api/entries/${note}`, { method: "PUT", cookie: owner, body: { version: 1, body_json: link(`/${slug}`) } })).json()) as { version: number };
    expect((await call(`/ctrl/api/entries/${note}/publish`, { cookie: owner, body: { version: saved.version } })).status).toBe(200);
    const { entry: post } = (await (await call(`/ctrl/api/entries/${linking}`, { cookie: owner })).json()) as { entry: { version: number } };
    expect((await call(`/ctrl/api/entries/${linking}/unpublish`, { cookie: owner, body: { version: post.version } })).status).toBe(200);
    await settleSite();
    expect(check(await dashboard(owner), "goneLinks").first).toMatchObject({ id: note, title: "See this" });
  });

  it("asks the live site about many departed addresses with one read per route file", async () => {
    const names = Array.from({ length: 1200 }, (_, index) => `/walk-${String(index).padStart(4, "0")}`);
    const versionId = `served-${crypto.randomUUID()}`;
    const object = { key: "site/objects/page", type: "text/html; charset=utf-8" };
    const files = [names.slice(0, 600), names.slice(600)].map((held, index) => ({ first: held[0]!, key: `site/objects/${versionId}-${index}`, file: { paths: Object.fromEntries(held.filter((_, at) => at % 2 === 0).map((path) => [path, object])), redirects: { [held[1]!]: { to: "/", code: 301 } } } }));
    for (const { key, file } of files) await env.MEDIA.put(key, JSON.stringify(file));
    await env.MEDIA.put(versionListKey(versionId), JSON.stringify({ id: versionId, routes: files.map(({ first, key }) => ({ first, key })), notFound: object }));
    const read: string[] = [];
    const counting = { ...env, MEDIA: { get: (key: string) => (read.push(key), env.MEDIA.get(key)) } } as unknown as Env;
    const served = await servedPaths(counting, versionId, [...names, "/elsewhere"]);
    expect(served.size).toBe(602);
    expect([served.has("/walk-0000"), served.has("/walk-0001"), served.has("/walk-0003"), served.has("/walk-0601"), served.has("/elsewhere")]).toEqual([true, true, false, true, false]);
    expect(read.sort()).toEqual([versionListKey(versionId), ...files.map(({ key }) => key)].sort());
  });

  it("goes by the addresses that were live, not by one saved since", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const link = (href: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href } }] }] }] });
    const slug = `was-${crypto.randomUUID().slice(0, 8)}`;
    const version = async (id: string) => ((await (await call(`/ctrl/api/entries/${id}`, { cookie: owner })).json()) as { entry: { version: number } }).entry.version;
    await settleSite();
    const before = check(await dashboard(owner), "goneLinks").failing;
    // Someone else's draft had the address first and went to the trash.
    const { id: first } = (await (await call("/ctrl/api/entries", { cookie: owner, body: { type: "page" } })).json()) as { id: string };
    expect((await call(`/ctrl/api/entries/${first}`, { method: "PUT", cookie: owner, body: { version: await version(first), title: "First", slug } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${first}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    const page = await publishEntry(owner, "page", slug);
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: link(`/${slug}`) });
    expect((await call(`/ctrl/api/entries/${page}`, { method: "PUT", cookie: owner, body: { version: await version(page), slug: `${slug}-new` } })).status).toBe(200);
    expect(check(await dashboard(owner), "goneLinks").failing).toBe(before);
    // Taken down after such a change, it is gone from the address it was live at.
    const left = await publishEntry(owner, "page", `${slug}-left`);
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: link(`/${slug}-left`) });
    expect((await call(`/ctrl/api/entries/${left}`, { method: "PUT", cookie: owner, body: { version: await version(left), slug: `${slug}-other` } })).status).toBe(200);
    expect((await call(`/ctrl/api/entries/${left}/unpublish`, { cookie: owner, body: { version: await version(left) } })).status).toBe(200);
    // The queue may have built the site with the page already; the check goes by what visitors still get.
    await settleSite();
    expect(check(await dashboard(owner), "goneLinks").failing).toBe(before + 1);
  });

  it("goes by what the live site answers: a project without its page, and a section Make live took off", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const link = (href: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See this", marks: [{ type: "link", attrs: { href } }] }] }] });
    const name = crypto.randomUUID().slice(0, 8);
    const version = async (id: string) => ((await (await call(`/ctrl/api/entries/${id}`, { cookie: owner })).json()) as { entry: { version: number } }).entry.version;
    const save = async (id: string, fields: object) => expect((await call(`/ctrl/api/entries/${id}`, { method: "PUT", cookie: owner, body: { version: await version(id), ...fields } })).status).toBe(200);
    const create = async (type: string) => ((await (await call("/ctrl/api/entries", { cookie: owner, body: { type } })).json()) as { id: string }).id;
    const failing = async () => check(await dashboard(owner), "goneLinks").failing;
    const project = await create("project");
    const publish = async () => expect((await call(`/ctrl/api/entries/${project}/publish`, { cookie: owner, body: { version: await version(project) } })).status).toBe(200);
    await save(project, { title: "Oak stool", slug: `stool-${name}`, body_json: link("/"), fields: { ownPage: true } });
    await publish();
    // A draft had the section's address before it.
    const early = await create("page");
    await save(early, { title: "Early", slug: `letters-${name}` });
    expect((await call(`/ctrl/api/entries/${early}`, { method: "DELETE", cookie: owner })).status).toBe(200);
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: link(`/stool-${name}`) });
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { body_json: link(`/letters-${name}`) });
    await settleSite();
    expect((await call(`/stool-${name}`)).status).toBe(200);
    const before = await failing();
    const withoutSection = await env.DB.prepare("SELECT id FROM site_versions WHERE status = 'live'").first<{ id: string }>();
    const { settings } = (await (await call("/ctrl/api/settings", { cookie: owner })).json()) as { settings: { reading: { sections: { path: string; name: string }[] } } };
    const sections = [...settings.reading.sections, { ...settings.reading.sections[0]!, path: `/letters-${name}`, name: `Letters ${name}` }];
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: { ...settings.reading, sections } })).status).toBe(200);
    await settleSite();
    expect(await failing()).toBe(before - 1);
    expect((await call(`/ctrl/api/site-versions/${withoutSection!.id}/make-live`, { cookie: owner, body: {} })).status).toBe(202);
    await settleSite();
    expect((await call(`/letters-${name}`)).status).toBe(404);
    expect(await failing()).toBe(before);
    await save(project, { fields: { ownPage: false } });
    await publish();
    await settleSite();
    expect((await call(`/stool-${name}`)).status).toBe(404);
    expect(await failing()).toBe(before + 1);
    expect((await call("/ctrl/api/settings/reading", { method: "PUT", cookie: owner, body: settings.reading })).status).toBe(200);
    await settleSite();
  });

  it("keeps each month's score to compare with the next", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    const { seo } = await dashboard(owner);
    const month = new Date().toISOString().slice(0, 7);
    // Reading the dashboard records nothing; the daily cron run records the month's score.
    await env.DB.prepare("DELETE FROM monthly_counts WHERE name = 'seo_score' AND month = ?").bind(month).run();
    await dashboard(owner);
    expect(await env.DB.prepare("SELECT count FROM monthly_counts WHERE name = 'seo_score' AND month = ?").bind(month).first()).toBeNull();
    await recordMonthlySeoScore(env, Date.now());
    expect(await env.DB.prepare("SELECT count FROM monthly_counts WHERE name = 'seo_score' AND month = ?").bind(month).first()).toEqual({ count: seo!.score });
    const [year, number] = month.split("-").map(Number) as [number, number];
    const last = new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
    await env.DB.prepare("INSERT INTO monthly_counts (month, name, count) VALUES (?, 'seo_score', 40) ON CONFLICT (month, name) DO UPDATE SET count = 40").bind(last).run();
    expect((await dashboard(owner)).seo!.previousScore).toBe(40);
  });

  it("shows owners who did what, and leaves an author to their own entries", async () => {
    const owner = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "owner");
    await publishEntry(owner, "post", `dash-${crypto.randomUUID()}`, { title: "Freshly published" });
    const seen = await dashboard(owner);
    expect(seen.activity?.[0]).toMatchObject({ action: "publish", entryTitle: "Freshly published" });

    const author = await signedInAs(`dash-${crypto.randomUUID()}@site.example`, "author");
    const own = await dashboard(author);
    expect(own.seo).toBeNull();
    expect(own.activity).toBeNull();
    expect(own.counts.messages).toBeNull();
    expect(own.counts.published.total).toBe(0);
    expect(own.drafts).toEqual([]);
  });
});
