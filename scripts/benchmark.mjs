// npm run benchmark [-- 10 100 1000]: times everyday actions on sites with that many posts, each on an empty local site.
// It needs npm run build and wrangler.local.jsonc. The numbers are for comparing two copies of Kaku on one computer:
// they leave out the distance to Cloudflare and what its storage takes to answer.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { startLocalSite } from "./local-site.mjs";

const PORT = 8990;
const RUNS = 5;
const THEMES = ["folio", "satori", "minimal"];
const PAGE_READS = 40;
const LIVE_WITHIN_MS = 60_000;
const ACCOUNT = "benchmark-writer";
const SETTLE_MS = 300;
const PARAGRAPHS = 8;
const SENTENCE = "The harbour was quiet that morning, and the boats kept close to the wall while the tide went out. ";

const sizes = process.argv.slice(2).map(Number);
if (sizes.some((size) => !Number.isInteger(size) || size < 1)) throw new Error("Give whole numbers of posts, such as 10 100 1000.");

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (times) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const quoted = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replaceAll("'", "''")}'`);
const insert = (table, row) => `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(quoted).join(", ")});`;
const text = (words) => ({ type: "text", text: words });
const bodyOf = (n) =>
  JSON.stringify({ type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [text(`Part ${n}`)] }, ...Array.from({ length: PARAGRAPHS }, (_, i) => ({ type: "paragraph", content: [text(`${n}.${i} ${SENTENCE.repeat(3)}`)] }))] });

/** Published posts as the admin stores them, a tag in ten and a category in five, and one picture row per post. */
function seedOf(count) {
  const now = new Date().toISOString();
  const rows = [insert("users", { id: ACCOUNT, email: "writer@site.example", name: "Writer", role: "author", first_sign_in_at: now, created_at: now })];
  for (let n = 0; n < count; n++) {
    const [id, publication, slug, date] = [`post-${n}`, `publication-${n}`, `seed-${n}`, new Date(Date.UTC(2026, 0, 1) - n * 86_400_000).toISOString()];
    const words = { section: "/blog", title: `Seed post ${n}`, subtitle: "", body_json: bodyOf(n), excerpt: `What happened on day ${n}.`, cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: 0, menu_order: 0 };
    rows.push(insert("entries", { id, type: "post", public_path: `/${slug}`, slug, status: "published", ...words, published_publication_id: publication, published_at: date, save_id: id, created_by: ACCOUNT, created_at: date, updated_at: date, updated_by: ACCOUNT }));
    rows.push(insert("entry_publications", { id: publication, entry_id: id, data_json: JSON.stringify({ entryId: id, type: "post", path: `/${slug}`, ...words, tags: [`Tag ${n % 10}`], category: `Category ${n % 5}`, author: "Writer", published_at: date, updated_at: date }), published_by: ACCOUNT, published_at: date }));
    rows.push(insert("published_state", { key: `entry:${id}`, value_json: JSON.stringify(publication), op_seq: 0 }));
    rows.push(insert("media", { id: `picture-${n}`, r2_key: `media/library/picture-${n}.jpg`, filename: `picture-${n}.jpg`, mime: "image/jpeg", bytes: 1000, width: 1600, height: 1000, alt: "", sha256: String(n), uploaded_by: ACCOUNT, uploaded_at: date }));
  }
  return rows.join("\n");
}

const megabytesOf = (processGroup) => {
  const lines = execFileSync("ps", ["-A", "-o", "pgid=,rss=,comm="], { encoding: "utf8" }).split("\n").map((line) => line.trim().split(/\s+/));
  return Math.max(...lines.filter(([group, , command]) => Number(group) === processGroup && command?.includes("workerd")).map(([, kilobytes]) => Number(kilobytes) / 1024));
};

async function measure(count) {
  const site = await startLocalSite(PORT, { seedSql: seedOf(count) });
  const measured = {};
  try {
    const joined = await fetch(`${site.origin}/ctrl/api/auth/invite`, { method: "POST", headers: { Origin: site.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: site.invites.owner, name: "Owner" }) });
    if (!joined.ok) throw new Error(`The invite answered ${joined.status}: ${await joined.text()}`);
    const cookie = joined.headers.get("set-cookie").split(";")[0];
    const api = async (method, path, body) => {
      const answer = await fetch(`${site.origin}/ctrl/api${path}`, { method, headers: { Origin: site.origin, Cookie: cookie, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}: ${(await answer.text()).slice(0, 300)}`);
      return answer.json();
    };
    const visit = async (path, headers = {}) => {
      const answer = await fetch(site.origin + path, { headers });
      return { status: answer.status, html: await answer.text() };
    };
    // The first visit, which startLocalSite makes to see whether the server answers, asks for the first build.
    const builtFrom = performance.now();
    while ((await visit(`/seed-${count - 1}`)).status !== 200) {
      if (performance.now() - builtFrom > LIVE_WITHIN_MS) throw new Error("The first build did not finish.");
      await pause(5);
    }
    measured["First build"] = [performance.now() - builtFrom];
    /** Runs a change, and times its answer and the moment visitors get it. */
    const change = async (name, act, path, isThere) => {
      const from = performance.now();
      const answered = act().then(() => performance.now() - from);
      let refused;
      answered.catch((error) => (refused = error));
      while (!isThere(await visit(path))) {
        if (refused) throw refused;
        if (performance.now() - from > LIVE_WITHIN_MS) throw new Error(`${name}: not on the site after ${LIVE_WITHIN_MS} ms`);
        await pause(5);
      }
      const live = performance.now() - from;
      (measured[`${name}: saved`] ??= []).push(await answered);
      (measured[`${name}: on the site`] ??= []).push(live);
      await pause(SETTLE_MS);
    };
    const time = async (name, act, runs = PAGE_READS) => {
      for (let run = 0; run < runs; run++) {
        const from = performance.now();
        await act(run);
        (measured[name] ??= []).push(performance.now() - from);
      }
    };

    const { settings } = await api("GET", "/settings");
    const titled = (title) => api("PUT", "/settings/general", { ...settings.general, title });
    for (let run = 0; run < RUNS; run++) {
      await change("Site title", () => titled(`Title ${run}`), "/", ({ html }) => html.includes(`Title ${run}`));
      const { id } = await api("POST", "/entries", { type: "post" });
      const { version } = await api("PUT", `/entries/${id}`, { version: 1, title: `Fresh ${run}`, slug: `fresh-${run}`, body_json: bodyOf(run) });
      await change("Publish a post", () => api("POST", `/entries/${id}/publish`, { version }), `/fresh-${run}`, ({ status }) => status === 200);
      const theme = THEMES[run % THEMES.length];
      const { defaultMode, accents, fonts } = JSON.parse(readFileSync(new URL(`../themes/${theme}/theme.json`, import.meta.url), "utf8"));
      const before = (await visit("/")).html;
      await change("Theme", () => api("PUT", "/appearance", { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] }), "/", ({ html }) => html !== before);
      await change("Header menu", () => api("PUT", "/menus/header", { items: [{ label: `Menu ${run}`, url: "/blog" }] }), "/", ({ html }) => html.includes(`Menu ${run}`));
    }
    await time("Picture’s alternative text: saved", (run) => api("PUT", `/media/picture-${run}`, { alt: `A boat ${run}` }), RUNS);
    await time("Theme preview", async (run) => {
      const { status } = await visit(`/ctrl/theme-preview/${run % 2 ? "folio" : "journal"}`, { Cookie: cookie });
      if (status !== 200) throw new Error(`Theme preview answered ${status}`);
    }, RUNS);
    await time("Admin: dashboard", () => api("GET", "/dashboard"), RUNS);
    await time("Admin: list of posts", () => api("GET", "/entries?type=post"), RUNS);
    await time("Visitor: home page", () => visit("/"));
    await time("Visitor: post", (run) => visit(`/seed-${(run * 7) % count}`));
    await time("Visitor: list", () => visit("/blog"));
    return { ...Object.fromEntries(Object.entries(measured).map(([name, times]) => [name, Math.round(median(times))])), "Server memory (MB)": Math.round(megabytesOf(site.processGroup)) };
  } finally {
    site.stop();
  }
}

const wanted = sizes.length ? sizes : [10, 100, 1000];
const results = [];
for (const size of wanted) results.push(await measure(size));
const nameWidth = Math.max(...Object.keys(results[0]).map((name) => name.length));
const line = (name, values) => console.log(`${name.padEnd(nameWidth)}${values.map((value) => String(value).padStart(9)).join("")}`);
line("Medians in ms, by number of posts", wanted);
for (const name of Object.keys(results[0])) line(name, results.map((result) => result[name]));
