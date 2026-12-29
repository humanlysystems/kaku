// Takes the picture each built-in theme has in Appearance › Themes: the theme's home page as Kaku draws it, with
// sample posts, from a site of its own in a temporary folder. pictures.json records the theme files each picture
// was taken from, so npm run check fails when a theme changed and its picture did not.
//
//   node scripts/theme-pictures.mjs             take the pictures that are out of date
//   node scripts/theme-pictures.mjs night iki   take these again
//   node scripts/theme-pictures.mjs --check     fail when a picture is out of date
//
// Taking pictures needs npm run build, wrangler.local.jsonc (see README) and `npx playwright install chromium`.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalSite } from "./local-site.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const themesFolder = join(root, "themes");
const picturesFolder = join(root, "admin", "theme-pictures");
const recordPath = join(picturesFolder, "pictures.json");
const PORT = 8953;
/** The size the cards declare (admin/src/components/theme-pictures.ts). */
const PICTURE = { width: 1280, height: 800 };
const QUALITY = 72;
const PAGES_AT_ONCE = 4;
const STEP_TIMEOUT_MS = 15_000;

const themes = readdirSync(themesFolder).filter((name) => existsSync(join(themesFolder, name, "templates"))).sort();

/** One value for all the files of a theme, whatever order the disk lists them in. */
function fingerprint(theme) {
  const folder = join(themesFolder, theme);
  const hash = createHash("sha256");
  const paths = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split("\\").join("/"));
  for (const path of paths.sort()) hash.update(path).update("\0").update(readFileSync(join(folder, path))).update("\0");
  return hash.digest("hex");
}

const record = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, "utf8")) : {};
const isCurrent = (theme) => record[theme] === fingerprint(theme) && existsSync(join(picturesFolder, `${theme}.jpg`));

const POSTS = [
  ["What I keep in my notebook", "Lists, mostly. And the odd drawing."],
  ["A small garden, one year in", "Twelve months, four beds and too much mint."],
  ["The long way to the coast", "Three days on foot, and one very good pie."],
  ["Bread for beginners", "Flour, water, salt and a free Sunday."],
  ["Walking the ridge in October", "Cold hands, clear light, nobody else."],
  ["Notes on slow mornings", "What changed when I stopped reaching for my phone first."],
];
/** Sky, far hills, near hills and foreground of each post's drawn cover. */
const SCENES = [
  ["#f3b48a", "#c8674a", "#7b3b3f", "#3a2230"],
  ["#cfe3ee", "#8fb3c4", "#4f7687", "#24414e"],
  ["#f5dfb0", "#c9a75e", "#7f7a3f", "#3c4526"],
  ["#d9d3e8", "#9a8fbd", "#5c5487", "#2b2849"],
  ["#bfe0d0", "#6fae95", "#3a7463", "#173c35"],
  ["#f6e6dc", "#d9a58c", "#9b6450", "#4a2f2a"],
];

function sceneHtml([sky, far, near, front], index) {
  const hill = (y, layer) => `M0 ${y} ${Array.from({ length: 15 }, (_, x) => `L${x * 100} ${Math.round(y + Math.sin(x * (0.7 + layer * 0.23) + index * 1.7) * 60 + Math.sin(x * 1.9 + layer) * 26)}`).join(" ")} V900 H0Z`;
  return `<body style="margin:0"><svg width="1400" height="900"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect width="1400" height="900" fill="url(#g)"/><circle cx="${300 + index * 140}" cy="230" r="70" fill="#fff" opacity=".75"/><path d="${hill(470, 1)}" fill="${far}"/><path d="${hill(600, 2)}" fill="${near}"/><path d="${hill(740, 3)}" fill="${front}"/></svg>`;
}

async function writePosts(origin, context, page) {
  const send = async (method, path, data, headers = {}) => {
    const response = await context.request.fetch(`${origin}/ctrl/api${path}`, { method, headers: { Origin: origin, ...headers }, data });
    if (!response.ok()) throw new Error(`${method} ${path} answered ${response.status()}: ${await response.text()}`);
    return response.json();
  };
  await page.setViewportSize({ width: 1400, height: 900 });
  for (const [index, [title, excerpt]] of POSTS.entries()) {
    await page.setContent(sceneHtml(SCENES[index], index));
    const { media } = await send("POST", `/media?filename=scene-${index}.jpg`, await page.screenshot({ type: "jpeg", quality: 85 }), { "Content-Type": "application/octet-stream" });
    const { id } = await send("POST", "/entries", { type: "post" });
    const text = `${excerpt} It started as a small habit and turned into the part of the week I look forward to. I wrote this down so I remember how it went, and so I can find the way back.`;
    const { version } = await send("PUT", `/entries/${id}`, { version: 1, title, slug: title.toLowerCase().replace(/[^a-z]+/g, "-"), excerpt, cover_media_id: media.id, body_json: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }) });
    await send("POST", `/entries/${id}/publish`, { version });
  }
}

async function takePictures(wanted) {
  const { chromium } = await import("playwright");
  const site = await startLocalSite(PORT);
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ reducedMotion: "reduce" });
    context.setDefaultTimeout(STEP_TIMEOUT_MS);
    const invited = await context.request.post(`${site.origin}/ctrl/api/auth/invite`, { headers: { Origin: site.origin }, data: { token: site.invites.owner, name: "Owner" } });
    if (!invited.ok()) throw new Error(`The owner could not sign in: ${invited.status()}`);
    await writePosts(site.origin, context, await context.newPage());
    const waiting = [...wanted];
    await Promise.all(
      Array.from({ length: PAGES_AT_ONCE }, async () => {
        const page = await context.newPage();
        await page.setViewportSize(PICTURE);
        for (let theme; (theme = waiting.shift()); ) {
          const response = await page.goto(`${site.origin}/ctrl/theme-preview/${theme}`, { waitUntil: "networkidle" });
          if (response?.status() !== 200) throw new Error(`The preview of ${theme} answered ${response?.status()}`);
          await page.screenshot({ path: join(picturesFolder, `${theme}.jpg`), type: "jpeg", quality: QUALITY });
          record[theme] = fingerprint(theme);
        }
      }),
    );
  } finally {
    await browser?.close();
    site.stop();
  }
  writeFileSync(recordPath, `${JSON.stringify(Object.fromEntries(themes.filter((theme) => record[theme]).map((theme) => [theme, record[theme]])), null, 2)}\n`);
}

const named = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const unknown = named.filter((name) => !themes.includes(name));
if (unknown.length) throw new Error(`No such theme: ${unknown.join(", ")}`);
const wanted = named.length ? named : themes.filter((theme) => !isCurrent(theme));

if (process.argv.includes("--check")) {
  for (const theme of wanted) console.error(`The picture of ${theme} is out of date: run npm run theme:pictures.`);
  process.exit(wanted.length ? 1 : 0);
}
if (wanted.length) await takePictures(wanted);
console.log(wanted.length ? `Took ${wanted.length} theme pictures.` : "Every theme picture is up to date.");
