// Run after npm run build, using the offline Wrangler configuration. All state is
// disposable. Seed the local simulator by prepared statement, then only use HTTP.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { request } from "playwright";
import { startLocalSite } from "./local-site.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const count = Number(process.argv[2] ?? 100);
const samples = Number(process.argv[3] ?? 5);
const rich = process.argv.includes("--rich");
// The rich fixture pins ten posts on a 100k site. With the default ten
// posts per page, new unpinned articles start on page two.
const pins = rich ? Math.ceil(count / 10000) : 0;
const archive = pins < 10 ? "/blog" : "/blog/page/" + (1 + Math.floor(pins / 10));
if (![count, samples].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error("Expected positive integer counts");
const tag = (n) => String(n).padStart(6, "0");
const body = (text) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
let local;
function seedLocal(dir) {
  local = dir;
  const root = join(dir, "v3/d1/miniflare-D1DatabaseObject");
  const file = readdirSync(root).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  const db = new DatabaseSync(join(root, file));
  try {
    const statements = new Map();
    const insert = (table, values) => {
      if (!statements.has(table)) statements.set(table, db.prepare("INSERT INTO " + table + "(" + Object.keys(values) + ") VALUES (" + Object.values(values).map(() => "?") + ")"));
      statements.get(table).run(...Object.values(values));
    };
    const author = "seed-writer";
    const now = new Date().toISOString();
    db.exec("BEGIN");
    insert("users", { id: author, email: "seed@site.example", name: "Writer", role: "author", first_sign_in_at: now, created_at: now });
    for (let n = 0; n < count; n++) {
      const id = "p" + tag(n), publication = "v" + tag(n), slug = "seed-" + n;
      const age = rich ? Math.floor(n / 128) * 128 + (n * 17) % 128 : n;
      const date = new Date(Date.UTC(2025, 0, 1) - age * 60000).toISOString();
      const extra = rich ? ". " + "Blue waves roll through the harbour while the trawlers return with their catch. ".repeat(10 + n % 10) : "";
      const words = { section: "/blog", title: "Seed story " + n, subtitle: "", body_json: body("The river meets the sea " + n + extra), excerpt: "", cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: rich && n % 10000 === 0 ? 1 : 0, menu_order: 0 };
      insert("entries", { id, type: "post", public_path: "/" + slug, slug, status: "published", ...words, published_publication_id: publication, published_at: date, save_id: id, created_by: author, created_at: date, updated_at: date, updated_by: author });
      insert("entry_publications", { id: publication, entry_id: id, data_json: JSON.stringify({ entryId: id, type: "post", path: "/" + slug, ...words, tags: rich ? ["Harbour", "Travel " + (n % 5)] : [], category: null, author: "Writer", author_id: author, published_at: date, updated_at: date }), published_by: author, published_at: date });
      insert("path_owners", { path: "/" + slug, match: "exact", owner_kind: "entry", owner_id: id });
      for (const [holder_kind, holder_id] of [["working", id], ["publication", publication]]) insert("path_holds", { path: "/" + slug, holder_kind, holder_id });
      insert("published_state", { key: "entry:" + id, value_json: JSON.stringify(publication), op_seq: 0 });
    }
    db.exec("COMMIT");
  } finally { db.close(); }
}
const started = Date.now();
const site = await startLocalSite(Number(process.env.KAKU_BENCHMARK_PORT ?? 18991), { seedLocal });
const origin = site.origin;
const admin = await request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin, Prefer: "respond-async" } });
const api = async (path, method = "GET", data) => {
  const result = await admin.fetch("/ctrl/api" + path, { method, data, timeout: 120000 });
  if (!result.ok()) throw Error(path + " returned " + result.status() + " " + (await result.text()).slice(0, 160));
  return result.json();
};
const first = async (path, proof, start, max = 60000) => {
  for (;;) {
    const r = await fetch(origin + path);
    const text = await r.text();
    if (proof === null ? r.status === 404 : r.ok && text.includes(proof)) return Date.now() - start;
    if (Date.now() - start > max) throw Error("Missing public result on " + path + ", status " + r.status);
    await wait(max > 60000 ? 750 : 10);
  }
};
const readings = [];
async function measure(action, request, path, proof) {
  const start = Date.now();
  const answer = await request();
  const ack = Date.now() - start;
  const live = path ? await first(path, proof, start) : undefined;
  const result = { action, ack, live };
  readings.push(result);
  console.log(JSON.stringify(result));
  return answer;
}
try {
  console.log(JSON.stringify({ count, samples, rich, seedMs: Date.now() - started }));
  await api("/auth/invite", "POST", { token: site.invites.owner, name: "Local" });
  const deep = "/seed-" + (count - 1);
  console.log({ initialMs: await first(deep, "Seed story " + (count - 1), Date.now(), 3600000) });
  const settings = (await api("/settings?policy=0")).settings.general;
  // Edit the oldest pre-existing post too. This exercises a different pack and
  // a far archive window, independently of the freshly created post.
  const original = "/entries/p" + tag(count - 1);
  const old = (await api(original)).entry;
  const revision = await measure("existing-save", () => api(original, "PUT", {
    version: old.version, title: old.title, slug: old.slug, body_json: body("Updated deep article"),
  }));
  await measure("existing-edit", () => api(original + "/publish", "POST", { version: revision.version }), deep, "Updated deep article");
  await measure("preview-pages", () => api("/appearance/preview-pages"));
  for (let i = 0; i < samples; i++) {
    const { id } = await measure("create", () => api("/entries", "POST", { type: "post" }));
    const slug = "river-notes-" + i;
    const title = "River crossing " + i;
    const endpoint = "/entries/" + id;
    let { entry: { version } } = await api(endpoint);
    for (const [action, text] of [["publish", "Kingfisher"], ["edit", "Willowbank"]]) {
      const saved = await measure("save", () => api(endpoint, "PUT", { version, title, slug, tags: ["Water"], body_json: body(text) }));
      const reply = await measure(action, () => api(endpoint + "/publish", "POST", { version: saved.version }), "/" + slug, text);
      version = reply.version;
      for (const path of [archive, "/tag/water"]) await first(path, title, Date.now(), 3000);
      const home = await fetch(origin + "/").then((r) => r.text());
      if (home.includes(title) !== (pins < 5)) throw Error("Incorrect position among pinned posts on home");
      if (rich) {
        if (!home.includes("Seed story 0")) throw Error("Missing pinned post");
        await first("/tag/harbour", "Seed story 0", Date.now(), 3000);
      }
      if (i === 0) {
        const hits = await fetch(origin + "/search-index.json?q=" + text).then((r) => r.json());
        if (hits.total !== 1 || hits.entries[0]?.p !== "/" + slug) throw Error("Incorrect search result");
        console.log({ searchMs: await first("/search?q=" + text, "/" + slug, Date.now()) });
        for (const path of ["/rss.xml", "/feed.xml", "/tag/water/feed.xml", "/blog/feed.xml"]) await first(path, title, Date.now(), 3000);
        const map = await fetch(origin + "/sitemap.xml").then((r) => r.text());
        const part = map.includes("<sitemapindex") ? await fetch(origin + "/sitemap.xml?part=1").then((r) => r.text()) : map;
        if (!part.includes("/" + slug + "</loc>")) throw Error("Missing published URL in sitemap");
      }
    }
    const name = "Field journal " + i;
    await measure("title", () => api("/settings/general", "PUT", { ...settings, title: name }), deep, name);
    await measure("unpublish", () => api(endpoint + "/unpublish", "POST", { version }), "/" + slug, null);
    if ((await fetch(origin + "/tag/water")).status !== 404) throw Error("Stale tag archive");
    for (const path of ["/", archive, ...(i === 0 ? ["/search?q=Willowbank", "/feed.xml", "/rss.xml"] : [])]) {
      const r = await fetch(origin + path);
      if (!r.ok || (await r.text()).includes("/" + slug)) throw Error("Stale result on " + path);
    }
  }
  for (let i = 0; i < samples; i++) {
    const theme = i % 2 ? "journal" : "night";
    const { defaultMode, accents, fonts, layouts } = JSON.parse(readFileSync(join("themes", theme, "theme.json"), "utf8"));
    const look = { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] };
    if (i % 2) {
      const { appearance, sections, menus } = await api("/appearance");
      await api("/appearance/preview/" + randomBytes(16).toString("hex"), "PUT", { appearance: { ...appearance, ...look }, sections: sections.map((s) => ({ ...s, layout: layouts[0].id, layoutOptions: {} })), menus, chosen: true });
      await wait(1000);
    }
    const proof = 'data-theme="' + theme + '"';
    await measure(i % 2 ? "use-save" : "theme", () => api("/appearance", "PUT", look), deep, proof);
    await first("/", proof, Date.now(), 3000);
  }
  for (const action of new Set(readings.map((r) => r.action))) {
    for (const field of ["ack", "live"]) {
      const ms = readings.filter((r) => r.action === action).flatMap((r) => r[field] ?? []).sort((a,b) => a-b);
      if (ms.length) console.log(JSON.stringify({ count, rich, action, field, samples: ms.length, p50: ms[Math.ceil(ms.length / 2) - 1], p95: ms[Math.ceil(ms.length * .95) - 1] }));
    }
  }
} catch (error) {
  const dir = join(local, "v3/d1/miniflare-D1DatabaseObject");
  const db = new DatabaseSync(join(dir, readdirSync(dir).find((p) => p.endsWith(".sqlite") && p !== "metadata.sqlite")), {readOnly:true});
  console.error(db.prepare("SELECT status,error FROM publish_jobs ORDER BY rowid DESC LIMIT 3").all());
  db.close();
  throw error;
} finally {
  await admin.dispose();
  site.stop();
}
