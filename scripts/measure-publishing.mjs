// Run after npm run build, using the offline Wrangler configuration. All state is
// disposable. Seed the local simulator by prepared statement, then only use HTTP.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { request } from "playwright";
import { observeMemory } from "./local-memory.mjs";
import { startLocalSite } from "./local-site.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const count = Number(process.argv[2] ?? 100);
const samples = Number(process.argv[3] ?? 5);
const stress = process.argv.includes("--stress");
const rounds = Number(process.argv.find(a=>a.startsWith("--rounds="))?.split("=")[1] ?? 1);
const rich = stress || process.argv.includes("--rich");
const themes = process.argv.includes("--all-themes") ? readdirSync("public/_kaku/compiled").filter(n => n.endsWith(".json")).sort().map(n => n.slice(0,-5)) : [];
if (process.argv.includes("--all-themes") && !themes.length) throw Error("Run npm run build:themes first");
// The rich fixture pins ten posts on a 100k site. With the default ten
// posts per page, new unpinned articles start on page two.
const pins = rich ? Math.ceil(count / 10000) : 0;
const archive = pins < 10 ? "/blog" : "/blog/page/" + (1 + Math.floor(pins / 10));
if (![count, samples, rounds].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error("Expected positive integer counts");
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
    const owner = "seed-writer";
    const now = new Date().toISOString();
    db.exec("BEGIN");
    insert("users", { id: owner, email: "seed@site.example", name: "Writer", role: "author", first_sign_in_at: now, created_at: now, author_slug: "writer" });
    if (stress) for (let n=1; n<=32; n++) insert("users", {id:"author-"+n,email:"writer-"+n+"@site.example",name:"Writer "+n,role:"author",first_sign_in_at:now,created_at:now,author_slug:"writer-"+n});
    for (let n = 0; n < count; n++) {
      const author = stress ? "author-"+(1+n%32) : owner;
      const id = "p" + tag(n), publication = "v" + tag(n), slug = "seed-" + n;
      const age = rich ? Math.floor(n / 128) * 128 + (n * 17) % 128 : n;
      const date = new Date(Date.UTC(2025, 0, 1) - age * 60000).toISOString();
      const extra = rich ? ". " + "Blue waves roll through the harbour while the trawlers return with their catch. ".repeat(10 + n % 10) : "";
      const words = { section: "/blog", title: "Seed story " + n, subtitle: "", body_json: body("The river meets the sea " + n + extra + (stress && n===2 ? "Long article content. ".repeat(7200) : "")), excerpt: "", cover_media_id: null, seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: rich && n % 10000 === 0 ? 1 : 0, menu_order: 0 };
      insert("entries", { id, type: "post", public_path: "/" + slug, slug, status: "published", ...words, published_publication_id: publication, published_at: date, save_id: id, created_by: author, created_at: date, updated_at: date, updated_by: author });
      insert("entry_publications", { id: publication, entry_id: id, data_json: JSON.stringify({ entryId: id, type: "post", path: "/" + slug, ...words, tags: rich ? ["Harbour", "Travel " + (n % 5), ...(stress ? ["Region " + (n % 311), "日本語 " + (n % 7)] : [])] : [], category: null, author: "Writer", author_id: author, published_at: date, updated_at: date }), published_by: author, published_at: date });
      insert("path_owners", { path: "/" + slug, match: "exact", owner_kind: "entry", owner_id: id });
      for (const [holder_kind, holder_id] of [["working", id], ["publication", publication]]) insert("path_holds", { path: "/" + slug, holder_kind, holder_id });
      insert("published_state", { key: "entry:" + id, value_json: JSON.stringify(publication), op_seq: 0 });
    }
    if (stress) for (let i=0;i<120;i++) insert("comments", {id:"c"+tag(i),entry_id:"p000002",name:"Reader",body:"Reply "+tag(i),status:"approved",created_at:now,ip_hash:"local"});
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
let memory;
const readings = [];
async function measure(action, request, path, proof) {
  const start = Date.now();
  const answer = await request();
  const ack = Date.now() - start;
  if (path && answer.live !== true) throw Error(action + " did not acknowledge a live change");
  const live = path ? await first(path, proof, start) : undefined;
  const result = { action, ack, live, startedAt: start };
  readings.push(result);
  console.log(JSON.stringify(result));
  return answer;
}
try {
  if (process.env.KAKU_MEMORY) memory = await observeMemory(site.inspectorPort,process.env.KAKU_MEMORY,process.env.KAKU_PROFILE);
  console.log(JSON.stringify({ count, samples, rich, rounds, themes: themes.length, seedMs: Date.now() - started }));
  await api("/auth/invite", "POST", { token: site.invites.owner, name: "Local" });
  const deep = "/seed-" + (count - 1);
  console.log({ initialMs: await first(deep, "Seed story " + (count - 1), Date.now(), 3600000) });
  await memory?.mark("history");
  const settings = (await api("/settings?policy=0")).settings.general;
  // Edit the oldest pre-existing post too. This exercises a different pack and
  // a far archive window, independently of the freshly created post.
  const history = process.argv.includes("--verify-history");
  const liveVersion = async () => (await api("/site-versions")).versions.find((v) => v.status === "live");
  const initial = history ? await liveVersion() : null;
  const original = "/entries/p" + tag(count - 1);
  const old = (await api(original)).entry;
  const revision = await measure("existing-save", () => api(original, "PUT", {
    version: old.version, title: old.title, slug: old.slug, body_json: body("Updated deep article"),
  }));
  await measure("existing-edit", () => api(original + "/publish", "POST", { version: revision.version }), deep, "Updated deep article");
  if (initial) {
    const start = Date.now();
    while ((await liveVersion())?.id === initial.id) {
      if (Date.now() - start > 60000) throw Error("No version after editing");
      await wait(150);
    }
    const diff = await api("/site-versions/" + initial.id + "/diff");
    if (!diff.entries.some((e) => e.path === deep && e.change === "text")) throw Error("Missing change to oldest article");
    await api("/site-versions/" + initial.id + "/make-live", "POST", {});
    await first(deep, "The river meets the sea " + (count - 1), start, 180000);
    if ((await fetch(origin + deep).then((r) => r.text())).includes("Updated deep article")) throw Error("Restore still showed the edit");
    console.log(JSON.stringify({ restoredOldest: true, ms: Date.now() - start }));
  }
  await memory?.mark("writing");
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
  if (stress) {
    const start = Date.now();
    await Promise.all([["/seed-2","Reply 000119"],["/seed-2?comments=3","Reply 000000"],["/author/writer-1","Seed story 0"],["/tag/harbour","Seed story 0"]]
      .map(([path,proof])=>first(path,proof,start,4000)));
    if (count > 128) await first("/tag/harbour?tags=2","Previous tags",Date.now(),3000);
    console.log(JSON.stringify({action:"concurrent",startedAt:start,ack:Date.now()-start}));
  }
  for (let round = 0; round < rounds; round++) for (let i = 0; i < (themes.length || samples); i++) {
    const theme = themes[i] ?? (i % 2 ? "journal" : "night");
    const rapid = process.argv.includes("--rapid") && round % 2 === 1;
    await memory?.mark("theme/" + round + "/" + theme);
    const { defaultMode, accents, fonts, layouts } = JSON.parse(readFileSync(join("themes", theme, "theme.json"), "utf8"));
    const look = { theme, mode: defaultMode, accent: accents[0], headingFont: fonts.heading[0], bodyFont: fonts.body[0] };
    if (i % 2 || rapid) {
      const { appearance, sections, menus } = await api("/appearance");
      await api("/appearance/preview/" + randomBytes(16).toString("hex"), "PUT", { appearance: { ...appearance, ...look }, sections: sections.map((s) => ({ ...s, layout: layouts[0].id, layoutOptions: {} })), menus, chosen: true });
      if (!rapid) await wait(1000);
    }
    const proof = 'data-theme="' + theme + '"';
    await measure(rapid ? "rapid" : i % 2 ? "use-save" : "theme", () => api("/appearance", "PUT", look), deep, proof);
    await first("/", proof, Date.now(), 3000);
    if (stress && i % 5 === 0) {
      await Promise.all([deep, "/blog", "/tag/harbour", "/seed-2"].map(path => first(path, proof, Date.now(), 4000)));
    }
  }
  if (stress) {
    await memory?.mark("styles");
    const { defaultMode:mode, accents, fonts } = JSON.parse(readFileSync("themes/minimal/theme.json","utf8"));
    const look = { theme:"minimal", mode, accent:accents[0], headingFont:fonts.heading[0], bodyFont:fonts.body[0] };
    await api("/appearance","PUT",look);
    const styles = async () => {
      const html = await fetch(origin + deep).then(r=>r.text());
      const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)];
      if (links.length<2) throw Error("Missing theme CSS");
      return (await Promise.all(links.map(async ([,link])=>{
        const response = await fetch(origin+link);
        if(!response.ok) throw Error("Missing immutable asset "+link);
        return response.text();
      }))).join("\n");
    };
    let before = await styles();
    for(let i=0;i<4;i++) for(const action of ["colour","font"]) {
      const index = i%2 ? 0 : 1;
      if(action==="colour") look.accent=accents[index];
      else look.headingFont=fonts.heading[index];
      const startedAt = Date.now();
      const answer = await api("/appearance","PUT",look);
      const ack = Date.now()-startedAt;
      const after = await styles();
      if(!answer.live || after===before) throw Error("Unchanged "+action+" stylesheet");
      before=after;
      const result={action,ack,live:Date.now()-startedAt,startedAt};
      console.log(JSON.stringify(result));
      readings.push(result);
    }
  }
  if (process.argv.includes("--exports")) {
    for (const path of ["/llms.txt", "/llms-full.txt"]) {
      const start = Date.now();
      const response = await fetch(origin + path);
      if (!response.ok) throw Error(path + " returned " + response.status);
      const readyMs = Date.now() - start;
      let bytes = 0, posts = 0, tail = "";
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        bytes += chunk.length;
        const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
        tail = lines.pop();
        for (const line of lines) if (/^Seed story \d+$/.test(line)) posts++;
      }
      if (posts !== count) throw Error(path + " exported " + posts + " of " + count);
      console.log(JSON.stringify({ path, posts, bytes, readyMs, totalMs: Date.now() - start }));
    }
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
  try { await memory?.close(); } finally { await admin.dispose(); site.stop(); }
}
