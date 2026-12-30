// npm run benchmark [-- 10 100 1000] [-- --samples 30] [-- --json numbers.json]: times everyday actions on sites with that many posts, each
// on an empty local site. It needs npm run build and wrangler.local.jsonc. The numbers are for comparing two copies of
// Kaku on one computer: they leave out the distance to Cloudflare and what its storage takes to answer. To measure
// another copy with this same script, name its folder in KAKU_BENCHMARK_ROOT.
//
// A change counts as on the site when a visitor who had the page before gets the change itself: the words, the theme's
// own stylesheet, the picture's text. A page that differs for another reason does not count.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(process.env.KAKU_BENCHMARK_ROOT ?? fileURLToPath(new URL("..", import.meta.url)));
const { startLocalSite } = await import(pathToFileURL(join(ROOT, "scripts/local-site.mjs")).href);
const PORT = Number(process.env.KAKU_BENCHMARK_PORT ?? 8990);
/** Samples per action, or as many as fit in the time below on a large site, and never fewer than the least. */
const SAMPLES = 20;
const LEAST_SAMPLES = 5;
const SECONDS_PER_ACTION = 7;
const LIVE_WITHIN_MS = 60_000;
const ACCOUNT = "benchmark-writer";
const TAGS = 60;
const CATEGORIES = 5;
const PARAGRAPHS = 8;
/** One post in this many is long, and one in this many has comments. */
const LONG_EVERY = 10;
const LONG_PARAGRAPHS = 80;
const COMMENTED_EVERY = 5;
const COMMENTS_EACH = 4;
/** Past the pause before the Publisher draws a look that is tried (PUBLISH.prepareAfterMs). The server is then waited for until it has drawn it. */
const TRIED_FOR_MS = 2_000;
/** From Use this theme to Save changes, for somebody who saves without looking around. */
const QUICK_SAVE_MS = 1_000;
/** The server is at rest once it has used no processor time for this long. */
const REST_MS = 60;
const SENTENCE = "The harbour was quiet that morning, and the boats kept close to the wall while the tide went out. ";
const START_THEME = "minimal";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
const jsonFile = option("--json");
/** So many samples of every action, however long they take. */
const wantedSamples = option("--samples");
const samplesAsked = wantedSamples === undefined ? null : Number(wantedSamples);
if (samplesAsked !== null && !(Number.isInteger(samplesAsked) && samplesAsked > 0)) throw new Error("Give a whole number of samples, such as --samples 30.");
const sizes = args.map(Number);
if (sizes.some((size) => !Number.isInteger(size) || size < 1)) throw new Error("Give whole numbers of posts, such as 10 100 1000.");

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quoted = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replaceAll("'", "''")}'`);
const insert = (table, row) => `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(quoted).join(", ")});`;
const text = (words) => ({ type: "text", text: words });
const bodyOf = (n, words = "") => {
  const length = n % LONG_EVERY === 0 ? LONG_PARAGRAPHS : PARAGRAPHS;
  return JSON.stringify({ type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [text(`Part ${n}`)] }, ...Array.from({ length }, (_, i) => ({ type: "paragraph", content: [text(`${n}.${i} ${words}${SENTENCE.repeat(3)}`)] }))] });
};
const slugOf = (n) => `seed-${n}`;

/** Published posts as the admin stores them, with covers, many tags, five categories and comments on one in five. */
function seedOf(count) {
  const now = new Date().toISOString();
  const rows = [insert("users", { id: ACCOUNT, email: "writer@site.example", name: "Writer", role: "author", first_sign_in_at: now, created_at: now })];
  // Stored as well as published: an edited post is published with the terms stored for it.
  for (let t = 0; t < TAGS; t++) rows.push(insert("terms", { id: `tag-${t}`, kind: "tag", slug: `tag-${t}`, name: `Tag ${t}` }));
  for (let c = 0; c < CATEGORIES; c++) rows.push(insert("terms", { id: `category-${c}`, kind: "category", slug: `category-${c}`, name: `Category ${c}` }));
  for (let n = 0; n < count; n++) {
    const [id, publication, slug, date] = [`post-${n}`, `publication-${n}`, slugOf(n), new Date(Date.UTC(2026, 0, 1) - n * 86_400_000).toISOString()];
    const words = { section: "/blog", title: `Seed post ${n}`, subtitle: "", body_json: bodyOf(n), excerpt: `What happened on day ${n}.`, cover_media_id: `picture-${n}`, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: 0, menu_order: 0 };
    const tagNumbers = [...new Set([n % TAGS, (n * 7 + 3) % TAGS])];
    const tags = tagNumbers.map((t) => `Tag ${t}`);
    for (const term of [...tagNumbers.map((t) => `tag-${t}`), `category-${n % CATEGORIES}`]) rows.push(insert("entry_terms", { entry_id: id, term_id: term }));
    rows.push(insert("entries", { id, type: "post", public_path: `/${slug}`, slug, status: "published", ...words, published_publication_id: publication, published_at: date, save_id: id, created_by: ACCOUNT, created_at: date, updated_at: date, updated_by: ACCOUNT }));
    rows.push(insert("entry_publications", { id: publication, entry_id: id, data_json: JSON.stringify({ entryId: id, type: "post", path: `/${slug}`, ...words, tags, category: `Category ${n % CATEGORIES}`, author: "Writer", published_at: date, updated_at: date }), published_by: ACCOUNT, published_at: date }));
    rows.push(insert("path_owners", { path: `/${slug}`, match: "exact", owner_kind: "entry", owner_id: id }));
    for (const [holder_kind, holder_id] of [["working", id], ["publication", publication]]) rows.push(insert("path_holds", { path: `/${slug}`, holder_kind, holder_id }));
    rows.push(insert("published_state", { key: `entry:${id}`, value_json: JSON.stringify(publication), op_seq: 0 }));
    rows.push(insert("media", { id: `picture-${n}`, r2_key: `media/library/picture-${n}.jpg`, filename: `picture-${n}.jpg`, mime: "image/jpeg", bytes: 1000, width: 1600, height: 1000, alt: `Picture ${n}`, sha256: String(n), uploaded_by: ACCOUNT, uploaded_at: date }));
    for (const [ref_kind, ref_id] of [["working", id], ["publication", publication]]) rows.push(insert("media_refs", { media_id: `picture-${n}`, ref_kind, ref_id }));
    if (n % COMMENTED_EVERY === 0) for (let c = 0; c < COMMENTS_EACH; c++) rows.push(insert("comments", { id: `comment-${n}-${c}`, entry_id: id, parent_id: c % 2 ? `comment-${n}-${c - 1}` : null, depth: c % 2, name: `Reader ${c}`, body: `${SENTENCE}(${n}.${c})`, status: "approved", created_at: now, ip_hash: "seed" }));
  }
  return rows.join("\n");
}

const themesFolder = join(ROOT, "themes");
const THEMES = readdirSync(themesFolder).filter((name) => existsSync(join(themesFolder, name, "templates"))).sort();
const squeezed = (css) => css.replace(/\/\*[\s\S]*?\*\/|\s+/g, "");
const ownCss = new Map(THEMES.map((name) => [name, squeezed(readFileSync(join(themesFolder, name, "assets/style.css"), "utf8"))]));
/** A style rule that no other theme's stylesheet has, without a file's address in it: what identifies the theme on a page. */
function signatureOf(theme) {
  const SHORTEST = 60;
  const rule = ownCss.get(theme).split("}").find((one) => one.length >= SHORTEST && !one.includes("url(") && [...ownCss].every(([name, css]) => name === theme || !css.includes(one)));
  if (!rule) throw new Error(`No rule in ${theme}'s stylesheet is its own.`);
  return rule;
}

const processesOf = (group) => execFileSync("ps", ["-A", "-o", "pgid=,rss=,time=,comm="], { encoding: "utf8" }).split("\n").map((line) => line.trim().split(/\s+/)).filter(([pgid, , , command]) => Number(pgid) === group && command?.includes("workerd"));
const megabytesOf = (group) => Math.max(...processesOf(group).map(([, kilobytes]) => Number(kilobytes) / 1024));
const processorTimeOf = (group) => processesOf(group).map(([, , time]) => time).join();
/** A change made while the change before is still being cleaned up waits for it; each sample here starts from rest. */
async function atRest(group) {
  const until = performance.now() + LIVE_WITHIN_MS;
  for (let before = ""; performance.now() < until; await pause(REST_MS)) {
    const now = processorTimeOf(group);
    if (now === before) return;
    before = now;
  }
  throw new Error("The server did not come to rest.");
}

const atPercent = (sorted, percent) => sorted[Math.min(sorted.length - 1, Math.ceil((percent / 100) * sorted.length) - 1)];
const rounded = (ms) => Math.round(ms * 10) / 10;
function summaryOf({ times, failures }) {
  const sorted = [...times].sort((a, b) => a - b);
  return { samples: times.length, failures: failures.length, ...(sorted.length ? { p50: rounded(atPercent(sorted, 50)), p95: rounded(atPercent(sorted, 95)), max: rounded(sorted.at(-1)) } : {}), ...(failures.length ? { reasons: [...new Set(failures)].slice(0, 5) } : {}) };
}

async function measure(count) {
  const site = await startLocalSite(PORT, { seedSql: seedOf(count) });
  const measured = {};
  const entry = (name) => (measured[name] ??= { times: [], failures: [] });
  try {
    const joined = await fetch(`${site.origin}/ctrl/api/auth/invite`, { method: "POST", headers: { Origin: site.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: site.invites.owner, name: "Owner" }) });
    if (!joined.ok) throw new Error(`The invite answered ${joined.status}: ${await joined.text()}`);
    const cookie = joined.headers.get("set-cookie").split(";")[0];
    const api = async (method, path, body) => {
      const answer = await fetch(`${site.origin}/ctrl/api${path}`, { method, headers: { Origin: site.origin, Cookie: cookie, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}: ${(await answer.text()).slice(0, 300)}`);
      return answer.json();
    };
    /** A page as a signed-out visitor asks for it. With `known`, their browser has it already and sends its ETag. */
    const visit = async (path, known) => {
      const answer = await fetch(site.origin + path, { headers: known ? { "If-None-Match": known } : {} });
      return { status: answer.status, etag: answer.headers.get("etag"), html: await answer.text() };
    };
    const liveGeneration = async () => (await api("GET", "/site-versions")).versions.find((version) => version.status === "live");

    // The first visit, which startLocalSite makes to see whether the server answers, asks for the first build. That build is not timed: it is under way before this line.
    const waitedFrom = performance.now();
    while ((await visit(`/${slugOf(count - 1)}`)).status !== 200) {
      if (performance.now() - waitedFrom > LIVE_WITHIN_MS) throw new Error("The first build did not finish.");
      await pause(5);
    }
    await atRest(site.processGroup);

    const sheets = new Map();
    /** True when the page's own stylesheets hold what only this theme's has. */
    const isIn = (theme) => async ({ html }) => {
      const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]);
      for (const link of links) if (!sheets.has(link)) sheets.set(link, squeezed((await visit(link)).html));
      return links.some((link) => sheets.get(link).includes(signatureOf(theme)));
    };
    if (!(await isIn(START_THEME)(await visit("/")))) throw new Error(`The site does not start in ${START_THEME}.`);

    /** Runs a change and times its answer and the moment a visitor who had the page gets the change. `before` is not timed, and the server may still be busy with it when the change comes. */
    const change = async (name, act, path, isThere, before = async () => {}) => {
      const [saved, onSite] = [entry(`${name}: saved`), entry(`${name}: on the site`)];
      const known = (await visit(path)).etag;
      const { generation } = await liveGeneration();
      await atRest(site.processGroup);
      await before();
      const from = performance.now();
      try {
        let refused;
        const answered = act().then(() => performance.now() - from);
        answered.catch((error) => (refused = error));
        while (!(await isThere(await visit(path, known)))) {
          if (refused) throw refused;
          if (performance.now() - from > LIVE_WITHIN_MS) throw new Error(`not on the site after ${LIVE_WITHIN_MS} ms`);
          await pause(2);
        }
        const live = performance.now() - from;
        saved.times.push(await answered);
        await atRest(site.processGroup);
        const now = await liveGeneration();
        if (now.generation !== generation + 1) throw new Error(`one change made ${now.generation - generation} site versions`);
        onSite.times.push(live);
      } catch (error) {
        onSite.failures.push(error.message);
        await atRest(site.processGroup);
      }
    };
    /** Repeats an action SAMPLES times, or fewer on a site where that takes too long. */
    const repeat = async (act, most = Infinity) => {
      const from = performance.now();
      for (let run = 0; run < most && (samplesAsked ? run < samplesAsked : run < SAMPLES && (run < LEAST_SAMPLES || performance.now() - from < SECONDS_PER_ACTION * 1000)); run++) await act(run);
    };
    const time = (name, act) =>
      repeat(async (run) => {
        const from = performance.now();
        try {
          await act(run);
          entry(name).times.push(performance.now() - from);
        } catch (error) {
          entry(name).failures.push(error.message);
        }
      });

    const { settings } = await api("GET", "/settings");
    await repeat((run) => change("Site title", () => api("PUT", "/settings/general", { ...settings.general, title: `Title ${run}` }), "/", ({ html }) => html.includes(`Title ${run}`)));
    await repeat(async (run) => {
      const { id } = await api("POST", "/entries", { type: "post" });
      const { version } = await api("PUT", `/entries/${id}`, { version: 1, title: `Fresh ${run}`, slug: `fresh-${run}`, body_json: bodyOf(run, "Newly written. ") });
      await change("New post", () => api("POST", `/entries/${id}/publish`, { version }), `/fresh-${run}`, ({ status, html }) => status === 200 && html.includes(`Fresh ${run}`) && html.includes("Newly written."));
    });
    await repeat(async (run) => {
      const n = run % count;
      const { entry: post } = await api("GET", `/entries/post-${n}`);
      const words = `Edited in run ${run}. `;
      const { version } = await api("PUT", `/entries/post-${n}`, { version: post.version, title: post.title, slug: post.slug, body_json: bodyOf(n, words) });
      await change("Edited post", () => api("POST", `/entries/post-${n}/publish`, { version }), `/${slugOf(n)}`, ({ status, html }) => status === 200 && html.includes(words.trim()));
    });
    await repeat((run) => change("Header menu", () => api("PUT", "/menus/header", { items: [{ label: `Menu ${run}`, url: "/blog" }] }), "/", ({ html }) => html.includes(`Menu ${run}`)));
    await repeat((run) => change("Picture's text", () => api("PUT", `/media/picture-${run % count}`, { alt: `A boat in run ${run}` }), `/${slugOf(run % count)}`, ({ html }) => new RegExp(`<img[^>]*alt="A boat in run ${run}"`).test(html)));

    const manifestOf = (theme) => JSON.parse(readFileSync(join(themesFolder, theme, "theme.json"), "utf8"));
    const lookOf = (theme) => {
      const { defaultMode, accents, fonts } = manifestOf(theme);
      return { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] };
    };
    const use = (theme) => api("PUT", "/appearance", lookOf(theme));
    const others = THEMES.filter((name) => name !== START_THEME);
    // Kaku keeps the pages of a theme it has drawn, so each theme is timed in one case only and never twice.
    const themesFor = (place) => others.filter((_, index) => index % 3 === place);
    const eachOf = (themes, act) => repeat((run) => act(themes[run]), themes.length);
    await eachOf(themesFor(0), async (theme) => {
      await change("Theme, first use", () => use(theme), "/", isIn(theme));
      await change("Theme, back again", () => use(START_THEME), "/", isIn(START_THEME));
    });
    /** Gives the server a theme as Use this theme does. */
    const choose = async (theme) => {
      const { appearance, sections, menus } = await api("GET", "/appearance");
      const [layout] = manifestOf(theme).layouts;
      await api("PUT", `/appearance/preview/${randomBytes(16).toString("hex")}`, { appearance: { ...appearance, ...lookOf(theme) }, sections: sections.map((section) => ({ ...section, layout: layout.id, layoutOptions: {} })), menus, chosen: true });
    };
    // A copy of Kaku from before looks were drawn ahead has no such address.
    const keepsTriedLooks = await choose(START_THEME).then(() => true, () => false);
    const chosenCases = [
      ["Theme, prepared", themesFor(1), async () => {
        await pause(TRIED_FOR_MS);
        await atRest(site.processGroup);
      }],
      ["Theme, saved a second after Use", themesFor(2), () => pause(QUICK_SAVE_MS)],
    ];
    for (const [name, themes, wait] of chosenCases) {
      if (!keepsTriedLooks) entry(name).failures.push("this copy of Kaku draws nothing before it is saved");
      else await eachOf(themes, async (theme) => {
        const chosenFirst = async () => {
          await choose(theme);
          await wait();
        };
        await change(name, () => use(theme), "/", isIn(theme), chosenFirst);
        await use(START_THEME);
        await atRest(site.processGroup);
      });
    }
    await time("Theme preview", async (run) => {
      const answer = await fetch(`${site.origin}/ctrl/theme-preview/${others[run % others.length]}`, { headers: { Cookie: cookie } });
      if (answer.status !== 200) throw new Error(`Theme preview answered ${answer.status}`);
      await answer.text();
    });
    await time("Admin: dashboard", () => api("GET", "/dashboard"));
    await time("Admin: list of posts", () => api("GET", "/entries?type=post"));
    const pages = { "home page": () => "/", post: (run) => `/${slugOf((run * 7) % count)}`, list: () => "/blog" };
    for (const [name, pathOf] of Object.entries(pages)) {
      await time(`Visitor: ${name}`, async (run) => {
        const { status } = await visit(pathOf(run));
        if (status !== 200) throw new Error(`${pathOf(run)} answered ${status}`);
      });
      const known = (await visit(pathOf(0))).etag;
      await time(`Visitor: ${name}, unchanged`, async () => {
        const { status } = await visit(pathOf(0), known);
        if (status !== 304) throw new Error(`${pathOf(0)} answered ${status}`);
      });
    }
    return { posts: count, serverMemoryMb: Math.round(megabytesOf(site.processGroup)), actions: Object.fromEntries(Object.entries(measured).map(([name, sample]) => [name, summaryOf(sample)])) };
  } finally {
    site.stop();
  }
}

const cell = (value) => String(value ?? "-").padStart(9);
const results = [];
for (const size of sizes.length ? sizes : [10, 100, 1000]) {
  const result = await measure(size);
  results.push(result);
  const width = Math.max(...Object.keys(result.actions).map((name) => name.length));
  console.log(`\n${size} posts, in ms${" ".repeat(Math.max(0, width - String(size).length - 13))}${["samples", "failed", "p50", "p95", "max"].map(cell).join("")}`);
  for (const [name, { samples, failures, p50, p95, max, reasons }] of Object.entries(result.actions)) console.log(`${name.padEnd(width)}${[samples, failures, p50, p95, max].map(cell).join("")}${reasons ? `  ${reasons.join("; ").slice(0, 160)}` : ""}`);
  console.log(`Memory of the whole local server process: ${result.serverMemoryMb} MB. It is not what one Worker holds on Cloudflare.`);
}
if (jsonFile) writeFileSync(jsonFile, `${JSON.stringify({ measuredAt: new Date().toISOString(), commit: execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), changedFiles: execFileSync("git", ["-C", ROOT, "status", "--porcelain"], { encoding: "utf8" }).split("\n").filter(Boolean).length, results }, null, 1)}\n`);
