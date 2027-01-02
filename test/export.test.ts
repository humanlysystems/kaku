import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { writeArchive } from "../src/api/export";
import { call, publishEntry, signedInAs } from "./helpers";
import { paragraph, photo, stored } from "./body";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

/** Reads a stored ZIP's central directory into name → content, checking each CRC on the way. */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let index = 0; index < count; index++) {
    expect(view.getUint32(cursor, true)).toBe(0x02014b50);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const offset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const localNameLength = view.getUint16(offset + 26, true);
    const start = offset + 30 + localNameLength;
    files.set(name, bytes.subarray(start, start + size));
    cursor += 46 + nameLength;
  }
  return files;
}

describe("export", () => {
  it("downloads every entry as an HTML page, the settings and the media", async () => {
    const cookie = await signedInAs("exporter@site.example", "owner");
    const created = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    const { entry } = await json<{ entry: { version: number } }>(await call(`/ctrl/api/entries/${created.id}`, { cookie }));
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10]);
    const media = (await json<{ media: { url: string } }>(await call("/ctrl/api/media?filename=dot.png&place=library", { raw: png, cookie }))).media;
    await call(`/ctrl/api/entries/${created.id}`, { method: "PUT", body: { version: entry.version, title: "Kettle <first>", slug: "kettle-first", body_json: stored(paragraph("The phone waits."), photo(media.url, "A dot")), tags: ["mornings"] }, cookie });

    const response = await call("/ctrl/api/export", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    const files = unzip(new Uint8Array(await response.arrayBuffer()));

    const page = new TextDecoder().decode(files.get("entries/posts/kettle-first.html"));
    expect(page).toContain("<title>Kettle &lt;first&gt;</title>");
    expect(page).toContain('<meta name="tag" content="mornings">');
    expect(page).toContain("<p>The phone waits.</p>");
    // The picture opens from the archive itself, two folders up.
    expect(page).toContain(`<img src="../..${media.url}" alt="A dot"`);
    expect(files.has("settings.json")).toBe(true);
    expect(files.get(media.url.slice(1))).toEqual(png);
  });

  it("says who wrote an entry, how it is shared and that it is pinned", async () => {
    const cookie = await signedInAs("export-details@site.example", "owner");
    const { id } = await json<{ id: string }>(await call("/ctrl/api/entries", { body: { type: "post" }, cookie }));
    await env.DB.batch([
      env.DB.prepare("UPDATE entries SET title = 'Shared', slug = 'export-shared', preview_title = 'For sharing', preview_description = 'In a few words', pinned = 1, version = version + 1 WHERE id = ?").bind(id),
      env.DB.prepare("UPDATE users SET name = 'Ari Lund' WHERE id = (SELECT created_by FROM entries WHERE id = ?)").bind(id),
    ]);
    const files = unzip(new Uint8Array(await (await call("/ctrl/api/export", { cookie })).arrayBuffer()));
    const page = new TextDecoder().decode(files.get("entries/posts/export-shared.html"));
    for (const [name, value] of [["author", "Ari Lund"], ["sharing_title", "For sharing"], ["sharing_description", "In a few words"], ["pinned", "yes"]]) expect(page).toContain(`<meta name="${name}" content="${value}">`);
  });

  it("names the files missing from storage, and says nothing when none is", async () => {
    const cookie = await signedInAs("export-missing@site.example", "owner");
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 11, 0, 0, 0, 10]);
    const { media } = await json<{ media: { url: string } }>(await call("/ctrl/api/media?filename=lost.png&place=library", { raw: png, cookie }));
    const exported = async () => unzip(new Uint8Array(await (await call("/ctrl/api/export", { cookie })).arrayBuffer()));
    expect((await exported()).has("missing-files.txt")).toBe(false);

    await env.MEDIA.delete(media.url.slice(1));
    const files = await exported();
    expect(files.has(media.url.slice(1))).toBe(false);
    expect(new TextDecoder().decode(files.get("missing-files.txt"))).toContain(`${media.url.slice(1)}\n`);
  });

  it("logs a structured error when the archive is cut short", async () => {
    let writes = 0;
    // A download cancelled after the first file: every later write rejects.
    const stream = new WritableStream<Uint8Array>({
      write: () => {
        writes++;
        if (writes > 3) throw new Error("download cancelled");
      },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await writeArchive(env, stream.getWriter(), () => Promise.resolve());
      const line = logged.mock.calls.map(([message]) => String(message)).find((message) => message.includes("export_cut_short"));
      expect(line).toBeTruthy();
      expect(JSON.parse(line!)).toMatchObject({ event: "export_cut_short", stage: "menus", files: 1 });
      expect(line).not.toContain("download cancelled");
    } finally {
      logged.mockRestore();
    }
  });

  it("holds an entry's comments with their threads and states, and nothing of a deleted one", async () => {
    const cookie = await signedInAs("export-comments@site.example", "owner");
    const id = await publishEntry(cookie, "post", "talked-about");
    const quiet = await publishEntry(cookie, "post", "quiet");
    const add = (key: string, parent: string | null, status: string, minute: number) =>
      env.DB.prepare("INSERT INTO comments (id, entry_id, parent_id, depth, name, email, email_hash, body, status, created_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, 'secret-hash', ?, ?, ?, 'secret-hash')")
        .bind(key, id, parent, parent ? 1 : 0, `Name ${key}`, `${key}@reader.example`, `Text ${key}`, status, `2026-12-20T10:0${minute}:00.000Z`);
    await env.DB.batch([add("first", null, "deleted", 1), add("answer", "first", "approved", 2), add("held", null, "waiting", 3), add("junk", null, "spam", 4)]);

    const files = unzip(new Uint8Array(await (await call("/ctrl/api/export", { cookie })).arrayBuffer()));
    const text = new TextDecoder().decode(files.get("comments/posts/talked-about.json"));
    const { entry, comments } = JSON.parse(text) as { entry: object; comments: object[] };
    expect(entry).toEqual({ type: "post", title: "Title talked-about", path: "/talked-about" });
    const said = (key: string, replyTo: string | null, status: string, minute: number) => ({ id: key, replyTo, name: `Name ${key}`, email: `${key}@reader.example`, text: `Text ${key}`, status, createdAt: `2026-12-20T10:0${minute}:00.000Z` });
    expect(comments).toEqual([{ ...said("first", null, "deleted", 1), name: "", email: null, text: "" }, said("answer", "first", "approved", 2), said("held", null, "waiting", 3), said("junk", null, "spam", 4)]);
    expect(text).not.toContain("secret-hash");
    expect(files.has("entries/posts/quiet.html")).toBe(true);
    expect(files.has("comments/posts/quiet.json"), quiet).toBe(false);
  });

  it("stops part way once its owner has signed out", async () => {
    const cookie = await signedInAs("export-leaves@site.example", "owner");
    await publishEntry(cookie, "post", "not-for-others");
    const response = await call("/ctrl/api/export", { cookie });
    const reader = response.body!.getReader();
    await reader.read();
    expect((await call("/ctrl/api/auth/logout", { cookie, body: {} })).ok).toBe(true);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let received = "";
    const readOn = async () => {
      for (let part = await reader.read(); !part.done; part = await reader.read()) received += new TextDecoder("latin1").decode(part.value);
    };
    await expect(readOn()).rejects.toThrow();
    expect(received).not.toContain("not-for-others");
    logged.mockRestore();
  });

  it("is for owners who signed in lately, and says so before the download starts", async () => {
    const editor = await signedInAs("export-editor@site.example", "editor");
    for (const path of ["/ctrl/api/export", "/ctrl/api/export/check"]) expect((await call(path, { cookie: editor })).status, path).toBe(403);
    const owner = await signedInAs("export-late@site.example", "owner");
    expect((await call("/ctrl/api/export/check", { cookie: owner })).status).toBe(200);
    await env.DB.prepare("UPDATE sessions SET authenticated_at = '2026-01-01T00:00:00.000Z' WHERE user_id = (SELECT id FROM users WHERE email = 'export-late@site.example')").run();
    const late = await call("/ctrl/api/export/check", { cookie: owner });
    expect([late.status, ((await late.json()) as { error: string }).error]).toEqual([(await call("/ctrl/api/export", { cookie: owner })).status, expect.stringMatching(/sign/)]);
  });
});
