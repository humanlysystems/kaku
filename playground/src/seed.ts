// Fills a new copy with the sample site. Settings and entries go through Kaku's own admin API, so
// they pass the checks a person's would; only what the API cannot make (people, sample pictures,
// comments, messages and past dates) is written straight into the tables.

import { randomId } from "../../src/lib/crypto";
import { nowIso } from "../../src/lib/time";
import { DAY_MS } from "../../src/config";
import { COMMENTED_POST, comments, EDITOR, ENTRIES, GENERAL, isoDaysAgo, MENUS, messages, OWNER, PICTURES, PICTURE_SIZE, type PictureName, type SampleEntry, SECTIONS, THEME } from "./sample";
import { sampleKey } from "./local-r2";
import { themeHome } from "../../themes/home";
import { manifestFor } from "../../themes/manifests";
import type { Section } from "../../src/db/settings";

/** Calls the copy's admin API as the owner and returns the answer. Throws when it is refused. */
export type AdminCall = (method: string, path: string, body: unknown) => Promise<Record<string, unknown>>;

export async function addPeople(db: D1Database): Promise<void> {
  const now = nowIso();
  await db.batch(
    [OWNER, EDITOR].flatMap((person) => [
      db.prepare("INSERT INTO users (id, email, name, role, first_sign_in_at, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(person.id, person.email, person.name, person.role, isoDaysAgo(60), isoDaysAgo(60)),
      // Stand-ins: they show in the lists, and no key anywhere can use them.
      ...person.passkeys.map((label) => db.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, label, created_at, last_used_at) VALUES (?, ?, ?, '', -7, ?, ?, ?)").bind(randomId(), person.id, randomId(), label, isoDaysAgo(60), now)),
    ]),
  );
}

async function addPictures(db: D1Database): Promise<Map<PictureName, string>> {
  const ids = new Map((Object.keys(PICTURES) as PictureName[]).map((name) => [name, randomId()]));
  await db.batch(
    [...ids].map(([name, id], index) =>
      db
        .prepare("INSERT INTO media (id, r2_key, folder, filename, mime, bytes, width, height, alt, sha256, variants_json, uploaded_by, uploaded_at) VALUES (?, ?, 'library', ?, 'image/webp', 36000, ?, ?, ?, '', ?, ?, ?)")
        .bind(id, sampleKey(name), `${name}.webp`, PICTURE_SIZE.width, PICTURE_SIZE.height, PICTURES[name], JSON.stringify([PICTURE_SIZE.smallWidth]), OWNER.id, isoDaysAgo(index)),
    ),
  );
  return ids;
}

async function addEntry(db: D1Database, admin: AdminCall, entry: SampleEntry, pictures: Map<PictureName, string>): Promise<string> {
  const { id } = (await admin("POST", "/entries", { type: entry.type })) as { id: string };
  const cover = entry.cover ? { cover_media_id: pictures.get(entry.cover) } : {};
  const { version } = await admin("PUT", `/entries/${id}`, { version: 1, ...entry.fields, ...cover });
  if (!entry.publish) return id;
  if ("inDays" in entry.publish) {
    await admin("POST", `/entries/${id}/publish`, { version, scheduledFor: new Date(Date.now() + entry.publish.inDays * DAY_MS).toISOString() });
    return id;
  }
  // Publishing keeps a date that is already there, so the date in the past goes in first.
  const publishedAt = isoDaysAgo(entry.publish.daysAgo);
  await db.prepare("UPDATE entries SET published_at = ? WHERE id = ?").bind(publishedAt, id).run();
  await admin("POST", `/entries/${id}/publish`, { version });
  await db.prepare("UPDATE entries SET updated_at = ? WHERE id = ?").bind(publishedAt, id).run();
  return id;
}

async function addReplies(db: D1Database, entryId: string): Promise<void> {
  await db.batch([
    ...comments().map((item) => db.prepare("INSERT INTO comments (id, entry_id, name, email, body, status, spam_score, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, 0, ?, '')").bind(randomId(), entryId, item.name, item.email, item.body, item.status, item.at)),
    ...messages().map((item) => db.prepare("INSERT INTO messages (id, name, email, email_hash, body, spam_score, status, created_at, ip_hash) VALUES (?, ?, ?, '', ?, 0, ?, ?, '')").bind(randomId(), item.name, item.email, item.body, item.status, item.at)),
  ]);
}

/** Adds everything after the people. The caller builds the site once, when this is done. */
export async function addSampleSite(db: D1Database, admin: AdminCall): Promise<void> {
  const pictures = await addPictures(db);
  await admin("PUT", "/settings/general", GENERAL);
  await admin("PUT", "/settings/reading", { sections: [] , home: [] });
  await admin("PUT", "/appearance", { theme: THEME, mode: "light", accent: "#A8432B", headingFont: "Bodoni Moda", bodyFont: "Lora" });
  // The home page is set out the way the theme does it, as a theme switch in Appearance would.
  await admin("PUT", "/settings/reading", { sections: SECTIONS, home: themeHome(manifestFor(THEME), SECTIONS as Section[], []) });
  for (const entry of ENTRIES) {
    const id = await addEntry(db, admin, entry, pictures);
    if (entry.fields.title === COMMENTED_POST) await addReplies(db, id);
  }
  await admin("PUT", "/menus/header", { items: MENUS.header });
  await admin("PUT", "/menus/footer", { items: MENUS.footer });
}
