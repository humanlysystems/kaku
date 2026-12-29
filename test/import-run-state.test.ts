// How an import's run treats the site around it: password-protected items stay drafts, Try again
// changes only image addresses, new sections take free addresses and hold them, the Publisher waits
// for the whole import, a lost queue message is sent again, Cancel never deletes a started import's
// file, comments are counted once, and the report names sections and says why comments were skipped.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type EntryRow, getEntry, saveWorkingCopy, entryLabels } from "../src/content/entries";
import { publishNow, schedule, unpublish } from "../src/content/publish";
import { redispatchStalledImports, resolveSections, runImportTask } from "../src/import/run";
import { forgetReadyImport } from "../src/import/store";
import { call, settleSite, signedInAs } from "./helpers";
import { OLD_ORIGIN, WXR } from "./import-fixtures";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

interface View {
  found: { categories: { name: string }[] };
  options: { sections: { value: string; label: string }[]; users: { id: string; you: boolean }[] } | null;
  report: {
    items: { live: number; total: number; added: number };
    comments: number;
    commentsSkipped: { reason: string; type?: string; count: number }[];
    sections: { existing: string[]; created: string[] };
    drafted: { title: string; reason: string }[];
  } | null;
}

/** The fixture with every address and title made unique to one test, so tests do not share entries. */
const exportFor = (tag: string, extra: (text: string) => string = (text) => text): string =>
  extra(WXR.replaceAll("notes-on-slow-mornings", `${tag}-notes`).replaceAll("<wp:post_name><![CDATA[about]]>", `<wp:post_name><![CDATA[${tag}-about]]>`).replaceAll("/about/", `/${tag}-about/`));

async function uploaded(cookie: string, text: string): Promise<{ id: string; view: View; me: string }> {
  const response = await call("/ctrl/api/imports?source=wordpress&filename=export.xml", { cookie, raw: bytes(text) });
  expect(response.status).toBe(201);
  const { id } = await json<{ id: string }>(response);
  const view = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie }));
  return { id, view, me: view.options!.users.find((user) => user.you)!.id };
}

async function start(cookie: string, id: string, view: View, me: string, choices: Partial<{ sections: Record<string, string>; copyImages: boolean; importComments: boolean; status: string; leaveOut: number[] }> = {}): Promise<void> {
  const sections = choices.sections ?? Object.fromEntries(view.found.categories.map((category) => [category.name, view.options!.sections[0]!.value]));
  const response = await call(`/ctrl/api/imports/${id}/start`, { cookie, body: { authors: { alex: me }, copyImages: false, importComments: false, status: "keep", ...choices, sections } });
  expect(response.status).toBe(200);
  await keepQueueOff(id);
}

/** A lease no message holds, so the queue's own deliveries leave the import to the test between steps. */
const keepQueueOff = (id: string) => env.DB.prepare("UPDATE imports SET lease_id = 'test', lease_until = ? WHERE id = ? AND status IN ('running', 'stopping')").bind(new Date(Date.now() + 60_000).toISOString(), id).run();

/** Runs one queue task as a fresh message would. */
async function step(id: string): Promise<{ status: string; step: string }> {
  await env.DB.prepare("UPDATE imports SET lease_id = NULL, lease_until = NULL WHERE id = ?").bind(id).run();
  await runImportTask(env, id);
  await keepQueueOff(id);
  return (await env.DB.prepare("SELECT status, step FROM imports WHERE id = ?").bind(id).first<{ status: string; step: string }>())!;
}

async function drain(id: string): Promise<string> {
  for (let round = 0; round < 200; round++) {
    const row = await step(id);
    if (!["running", "stopping"].includes(row.status)) return row.status;
  }
  throw new Error("The import did not finish.");
}

const entryBySlug = async (slug: string): Promise<EntryRow> => (await getEntry(env.DB, (await env.DB.prepare("SELECT id FROM entries WHERE slug = ?").bind(slug).first<{ id: string }>())!.id))!;
const actor = (userId: string) => ({ userId, userName: "Owner", ipPrefix: "", userAgent: "test" });

/**
 * What was imported from the sample file so far counts as another old site's. Every test uploads that file,
 * so each starts as a first import does; the tests about importing again upload it twice without this.
 */
const asAnotherOldSite = async (): Promise<void> => void (await env.DB.prepare("UPDATE import_items SET source_ref = 'another site ' || COALESCE(source_ref, '')").run());

describe("an import's run", () => {
  beforeEach(asAnotherOldSite);

  it("leaves out what an earlier import added, keeps edits made since, and brings back what was deleted", async () => {
    const owner = await signedInAs("import-again@example.com", "owner");
    const text = exportFor("again");
    const first = await uploaded(owner, text);
    await start(owner, first.id, first.view, first.me);
    expect(await drain(first.id)).toBe("done");
    const added = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM entries WHERE slug LIKE 'again-%' AND deleted_at IS NULL").first<{ n: number }>())!.n;
    const before = await added();

    const same = await call("/ctrl/api/imports?source=wordpress&filename=export.xml", { cookie: owner, raw: bytes(text) });
    expect(same.status).toBe(400);
    expect((await json<{ message: string }>(same)).message).toContain("already on your site");

    // The page is deleted here, so only it is new to the site; the post stays as it is.
    await env.DB.prepare("UPDATE entries SET deleted_at = ? WHERE slug = 'again-about'").bind(new Date().toISOString()).run();
    const second = await uploaded(owner, text);
    const found = (second.view as unknown as { found: { posts: { published: number }; pages: { published: number }; alreadyHere: { count: number; titles: string[] } } }).found;
    expect(found.posts.published).toBe(0);
    expect(found.pages.published).toBe(1);
    expect(found.alreadyHere.count).toBe(found.alreadyHere.titles.length);
    expect(found.alreadyHere.count).toBeGreaterThanOrEqual(1);
    await start(owner, second.id, second.view, second.me);
    expect(await drain(second.id)).toBe("done");
    expect(await added()).toBe(before);
  });

  it("recognises what was imported before items kept their identity, by title and date", async () => {
    const owner = await signedInAs("import-older@example.com", "owner");
    const text = exportFor("older");
    const first = await uploaded(owner, text);
    await start(owner, first.id, first.view, first.me);
    expect(await drain(first.id)).toBe("done");
    await env.DB.prepare("UPDATE import_items SET source_ref = NULL, title = title || ' (older)' WHERE import_id = ? AND kind = 'page'").bind(first.id).run();
    await env.DB.prepare("UPDATE import_items SET source_ref = NULL WHERE import_id = ?").bind(first.id).run();
    const { view } = await uploaded(owner, text);
    const found = (view as unknown as { found: { posts: { published: number }; pages: { published: number } } }).found;
    expect(found.posts.published).toBe(0);
    expect(found.pages.published).toBe(1);
  });

  it("asks about an older import's draft with the same title, and leaves out only what the owner says", async () => {
    const owner = await signedInAs("import-matches@example.com", "owner");
    // A draft kept no date from its file, so once its identity is unknown only the title is left.
    const text = exportFor("match", (wxr) => wxr.replace("<title>A draft</title>", "<title>Draft strategy</title>"));
    const first = await uploaded(owner, text);
    await start(owner, first.id, first.view, first.me);
    expect(await drain(first.id)).toBe("done");
    await env.DB.prepare("UPDATE import_items SET source_ref = NULL WHERE import_id = ?").bind(first.id).run();
    const entries = async () => (await env.DB.prepare("SELECT e.id, e.title, e.version FROM entries e WHERE e.title = 'Draft strategy' AND e.deleted_at IS NULL ORDER BY e.created_at").all<{ id: string; title: string; version: number }>()).results;
    const [older] = await entries();
    expect(older).toBeDefined();

    // The same file with one more post, as a newer export has: the published items are recognised by their date.
    const newer = text.replace(/<item>(?=\s*<title>Draft strategy)/, `<item><title>Another draft</title><wp:post_id>9001</wp:post_id><wp:post_name></wp:post_name><wp:post_date_gmt>2024-05-01 07:00:00</wp:post_date_gmt><wp:status>draft</wp:status><wp:post_type>post</wp:post_type><content:encoded><![CDATA[<p>New.</p>]]></content:encoded></item><item>`);
    interface Found { posts: { drafts: number }; mayBeHere: { seq: number; title: string; here: { entryId: string; isDraft: boolean } }[]; leftOut?: string[] }
    const foundIn = (view: View) => (view as unknown as { found: Found }).found;
    const again = await uploaded(owner, newer);
    expect(foundIn(again.view).posts.drafts).toBe(2);
    expect(foundIn(again.view).mayBeHere).toMatchObject([{ title: "Draft strategy", status: "draft", here: { entryId: older!.id, isDraft: true } }]);
    const { seq } = foundIn(again.view).mayBeHere[0]!;

    const refused = await call(`/ctrl/api/imports/${again.id}/start`, { cookie: owner, body: { authors: { alex: again.me }, sections: Object.fromEntries(again.view.found.categories.map(({ name }) => [name, again.view.options!.sections[0]!.value])), status: "keep", leaveOut: [seq === 0 ? 1 : 0] } });
    expect(refused.status).toBe(400);
    await start(owner, again.id, again.view, again.me, { leaveOut: [seq] });
    expect(await drain(again.id)).toBe("done");
    expect(await entries()).toEqual([older]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM entries WHERE title = 'Another draft'").first<{ n: number }>())!.n).toBe(1);
    const done = await json<View>(await call(`/ctrl/api/imports/${again.id}`, { cookie: owner }));
    expect(foundIn(done)).toMatchObject({ posts: { drafts: 1 }, leftOut: ["Draft strategy"] });
    expect(done.report!.items).toMatchObject({ total: 1, added: 1 });

    // Importing it too is the choice nobody has to make: the older draft stays as it is beside the new one.
    const both = await uploaded(owner, newer);
    expect(foundIn(both.view).mayBeHere).toHaveLength(1);
    await start(owner, both.id, both.view, both.me);
    expect(await drain(both.id)).toBe("done");
    const now = await entries();
    expect(now).toHaveLength(2);
    expect(now).toContainEqual(older);
  });

  it("imports a password-protected page as a draft and lists it in the report", async () => {
    const owner = await signedInAs("import-password@example.com", "owner");
    const text = exportFor("pw", (wxr) => wxr.replace("<wp:post_name><![CDATA[pw-about]]></wp:post_name>", "<wp:post_name><![CDATA[pw-about]]></wp:post_name><wp:post_password>secret</wp:post_password>"));
    const { id, view, me } = await uploaded(owner, text);
    await start(owner, id, view, me);
    expect(await drain(id)).toBe("done");
    expect((await entryBySlug("pw-about")).published_publication_id).toBeNull();
    const done = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(done.report?.drafted).toEqual([{ title: "About", reason: "password" }]);
    expect(done.report?.items.live).toBe(1);
  });

  it("turns an image it could not copy into a linked paragraph, so no outside address stays in the body", async () => {
    const owner = await signedInAs("import-outside@example.com", "owner");
    for (const copyImages of [true, false]) {
      const tag = copyImages ? "copying" : "not-copying";
      await asAnotherOldSite();
      const { id, view, me } = await uploaded(owner, exportFor(tag));
      await start(owner, id, view, me, { copyImages, status: "drafts" });
      expect(await drain(id)).toBe("done");
      const body = (await entryBySlug(`${tag}-notes`)).body_json;
      expect(body).not.toContain('"type":"image"');
      expect(body).toContain(`{"type":"text","marks":[{"type":"link","attrs":{"href":"${OLD_ORIGIN}/wp-content/uploads/2024/03/window.jpg"`);
    }
  });

  it("on Try again changes only image addresses, keeping unpublished posts unpublished and unpublished edits out of the live copy", async () => {
    const owner = await signedInAs("import-retry-state@example.com", "owner");
    const twoPosts = exportFor("rs", (wxr) => wxr.replace("<title>About</title>", "<title>Second</title>").replace("<wp:post_type>page</wp:post_type>", "<wp:post_type>post</wp:post_type>").replace("<p>Who writes here.</p>", `<p>Second.</p><img src="${OLD_ORIGIN}/wp-content/uploads/2024/03/window.jpg" alt="Window">`));
    const { id, view, me } = await uploaded(owner, twoPosts);
    await start(owner, id, view, me, { copyImages: true });
    expect(await drain(id)).toBe("done");
    const first = await entryBySlug("rs-notes");
    const second = await entryBySlug("rs-about");
    expect(first.published_publication_id).not.toBeNull();
    // The owner unpublishes one post and edits the other without publishing the edit.
    expect((await unpublish(env.DB, first, first.version, actor(me))).ok).toBe(true);
    const edited = await saveWorkingCopy(env.DB, second, { ...second, title: "Second, edited" }, await entryLabels(env.DB, second.id), second.version, { userId: me, ipPrefix: "", userAgent: "test", action: "entry_saved" });
    expect(edited.ok).toBe(true);
    // Tests have no network, so the copy that Try again makes is stood in for: the image is in Media now.
    await env.DB.prepare("UPDATE import_images SET state = 'copied', media_url = '/media/library/window.jpg' WHERE import_id = ?").bind(id).run();
    const progress = JSON.parse((await env.DB.prepare("SELECT progress_json FROM imports WHERE id = ?").bind(id).first<{ progress_json: string }>())!.progress_json);
    // Another owner chose Try again: the change is theirs, and the words of the live copy stay its publisher's.
    await signedInAs("import-retry-state-2@example.com", "owner");
    const retrier = (await env.DB.prepare("SELECT id FROM users WHERE email = 'import-retry-state-2@example.com'").first<{ id: string }>())!.id;
    await env.DB.prepare("UPDATE imports SET status = 'running', step = 'images', progress_json = ? WHERE id = ?").bind(JSON.stringify({ ...progress, retry: true, retryBy: retrier, imagePhase: "rewrite", nextSeq: 0 }), id).run();
    expect(await drain(id)).toBe("done");

    const unpublished = await entryBySlug("rs-notes");
    expect(unpublished.published_publication_id).toBeNull();
    expect(unpublished.body_json).toContain("/media/library/window.jpg");
    const kept = await entryBySlug("rs-about");
    expect(kept.title).toBe("Second, edited");
    expect(kept.body_json).toContain("/media/library/window.jpg");
    const live = await env.DB.prepare("SELECT data_json, published_by FROM entry_publications WHERE id = ?").bind(kept.published_publication_id).first<{ data_json: string; published_by: string }>();
    expect(live!.published_by).toBe(me);
    expect(await env.DB.prepare("SELECT created_by FROM site_ops WHERE idempotency_key = ?").bind(`import-images:${kept.published_publication_id}`).first()).toEqual({ created_by: retrier });
    const data = JSON.parse(live!.data_json) as { title: string; body_json: string };
    expect(data.title).toBe("Second");
    expect(data.body_json).toContain("/media/library/window.jpg");
    await settleSite();
  });

  it("gives a new section the address its name makes, checked against every owner, and holds it while the run lasts", async () => {
    const owner = await signedInAs("import-sections@example.com", "owner");
    await env.DB.prepare("INSERT INTO path_owners (path, match, owner_kind, owner_id) VALUES ('/my-cat', 'exact', 'redirect', '/my-cat')").run();
    const { sectionPaths, newSections } = await resolveSections(env.DB, "/ctrl", { sections: { "My Cat": "new:My Cat", Privacy: "new:Privacy" }, authors: {}, copyImages: false, importComments: false, status: "keep" });
    expect(sectionPaths).toEqual({ "My Cat": "/my-cat-2", Privacy: "/privacy-2" });
    expect(newSections.map((section) => section.path)).toEqual(["/my-cat-2", "/privacy-2"]);

    const { id, view, me } = await uploaded(owner, exportFor("sec", (wxr) => wxr.replaceAll("Travel", "Travel Notes")));
    await start(owner, id, view, me, { sections: { "Travel Notes": "new:Travel Notes", "": view.options!.sections[0]!.value } });
    const claim = () => env.DB.prepare("SELECT owner_kind, owner_id FROM path_owners WHERE path = '/travel-notes'").first();
    expect(await claim()).toEqual({ owner_kind: "section", owner_id: `import:${id}` });
    expect(await drain(id)).toBe("done");
    // Committed with the sections, the claim is given back in the same batch.
    expect(await claim()).toBeNull();
    const done = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(done.report?.sections.created).toEqual(["Travel Notes"]);
    expect(done.report?.sections.existing.length).toBe(1);
    expect(typeof done.report?.sections.existing[0]).toBe("string");
    await settleSite();
  });

  it("holds the Publisher during its publish step, so nothing it publishes goes live before it finishes", async () => {
    const owner = await signedInAs("import-hold@example.com", "owner");
    const { id, view, me } = await uploaded(owner, exportFor("hold"));
    await start(owner, id, view, me);
    let row = await step(id);
    while (row.step !== "publish") row = await step(id);
    // Publish messages until the post is published: the sections, the redirects, then the entries.
    while (!(await entryBySlug("hold-notes")).published_publication_id) row = await step(id);
    expect(row.status).toBe("running");
    await settleSite();
    expect((await call("/hold-notes", { origin: null })).status).toBe(404);
    expect(await drain(id)).toBe("done");
    // Finishing releases the hold: it keeps the group's last operation until the Publisher has applied it all.
    expect(await env.DB.prepare("SELECT released_through IS NOT NULL AS released FROM publish_holds WHERE import_id = ?").bind(id).first("released")).toBe(1);
    await settleSite();
    expect((await call("/hold-notes", { origin: null })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_holds WHERE import_id = ?").bind(id).first("n")).toBe(0);
  });

  it("is queued again by the cron once its message is lost", async () => {
    const owner = await signedInAs("import-stalled@example.com", "owner");
    const { id, view, me } = await uploaded(owner, exportFor("stall"));
    await start(owner, id, view, me);
    await env.DB.prepare("UPDATE imports SET updated_at = ?, lease_id = NULL, lease_until = NULL WHERE id = ?").bind(new Date(Date.now() - 10 * 60_000).toISOString(), id).run();
    const send = vi.fn(async () => undefined);
    const queued = await redispatchStalledImports({ ...env, CHECKS_QUEUE: { send } as unknown as Queue } as Env);
    expect(queued).toBeGreaterThanOrEqual(1);
    expect(send).toHaveBeenCalledWith({ task: "import", importId: id }, undefined);
    // One under a live lease is left alone.
    await env.DB.prepare("UPDATE imports SET lease_until = ? WHERE id = ?").bind(new Date(Date.now() + 60_000).toISOString(), id).run();
    send.mockClear();
    await redispatchStalledImports({ ...env, CHECKS_QUEUE: { send } as unknown as Queue } as Env);
    expect(send).not.toHaveBeenCalledWith({ task: "import", importId: id }, undefined);
    await env.DB.prepare("UPDATE imports SET lease_until = NULL WHERE id = ?").bind(id).run();
    expect(await drain(id)).toBe("done");
    await settleSite();
  });

  it("keeps a started import's file when Cancel loses the race to Start", async () => {
    const owner = await signedInAs("import-cancel@example.com", "owner");
    const { id } = await uploaded(owner, exportFor("cancel"));
    // Start won: the row is running by the time the guarded delete runs.
    await env.DB.prepare("UPDATE imports SET status = 'running' WHERE id = ?").bind(id).run();
    expect(await forgetReadyImport(env, id)).toBe(false);
    expect((await env.MEDIA.list({ prefix: `imports/${id}/` })).objects.length).toBeGreaterThan(0);
    await env.DB.prepare("UPDATE imports SET status = 'ready' WHERE id = ?").bind(id).run();
    expect(await forgetReadyImport(env, id)).toBe(true);
    expect((await env.MEDIA.list({ prefix: `imports/${id}/` })).objects).toEqual([]);
  });

  it("counts each comment once when a message is repeated, and says why comments were skipped", async () => {
    const owner = await signedInAs("import-comments@example.com", "owner");
    const withRecipeComment = exportFor("cm", (wxr) =>
      wxr.replace("<wp:post_type>recipe</wp:post_type>", "<wp:post_type>recipe</wp:post_type><wp:comment><wp:comment_id>9</wp:comment_id><wp:comment_author>Cook</wp:comment_author><wp:comment_date_gmt>2025-01-10 10:00:00</wp:comment_date_gmt><wp:comment_content>Tasty</wp:comment_content><wp:comment_approved>1</wp:comment_approved><wp:comment_parent>0</wp:comment_parent></wp:comment>"),
    );
    const { id, view, me } = await uploaded(owner, withRecipeComment);
    await start(owner, id, view, me, { importComments: true });
    let row = await step(id);
    while (row.step !== "comments") row = await step(id);
    const before = (await env.DB.prepare("SELECT progress_json FROM imports WHERE id = ?").bind(id).first<{ progress_json: string }>())!.progress_json;
    await step(id);
    // The message's work is stored but its progress is lost, so the next message does the chunk again.
    await env.DB.prepare("UPDATE imports SET step = 'comments', progress_json = ? WHERE id = ?").bind(before, id).run();
    expect(await drain(id)).toBe("done");
    const done = await json<View>(await call(`/ctrl/api/imports/${id}`, { cookie: owner }));
    expect(done.report?.comments).toBe(2);
    expect(done.report?.commentsSkipped).toEqual([{ reason: "skipped_type", type: "recipe", count: 1 }]);
    await settleSite();
  });

  it("dates an imported post's update on its original day only while nobody edited it, and never publishes a live item twice", async () => {
    const owner = await signedInAs("import-dates@example.com", "owner");
    const twoPosts = exportFor("ud", (wxr) => wxr.replace("<title>About</title>", "<title>Second</title>").replace("<wp:post_type>page</wp:post_type>", "<wp:post_type>post</wp:post_type>"));
    const { id, view, me } = await uploaded(owner, twoPosts);
    await start(owner, id, view, me);
    let row = await step(id);
    while (row.step !== "publish") row = await step(id);
    // Before the import publishes: the owner edits one post, and publishes the other themselves.
    const edited = await entryBySlug("ud-notes");
    expect((await saveWorkingCopy(env.DB, edited, { ...edited, title: "Notes, edited" }, await entryLabels(env.DB, edited.id), edited.version, { userId: me, ipPrefix: "", userAgent: "test", action: "entry_saved" })).ok).toBe(true);
    const own = await entryBySlug("ud-about");
    expect((await publishNow(env.DB, own, own.version, actor(me))).ok).toBe(true);
    expect(await drain(id)).toBe("done");
    const updatedTime = async (slug: string) => {
      const entry = await entryBySlug(slug);
      const data = await env.DB.prepare("SELECT data_json FROM entry_publications WHERE id = ?").bind(entry.published_publication_id).first<{ data_json: string }>();
      return (JSON.parse(data!.data_json) as { updated_at: string }).updated_at;
    };
    // The edited post went live with the edit, so it takes the real time, not 18 March 2024.
    expect(await updatedTime("ud-notes")).not.toBe("2024-03-18T07:30:00.000Z");
    // The post already live was left alone: one publication, the owner's.
    const publications = await env.DB.prepare("SELECT COUNT(*) AS n FROM entry_publications WHERE entry_id = ?").bind(own.id).first<{ n: number }>();
    expect(publications?.n).toBe(1);
    await settleSite();
  });

  it("leaves an imported item someone scheduled before the import published it", async () => {
    const owner = await signedInAs("import-scheduled@example.com", "owner");
    const { id, view, me } = await uploaded(owner, exportFor("sc"));
    await start(owner, id, view, me);
    let row = await step(id);
    while (row.step !== "publish") row = await step(id);
    const entry = await entryBySlug("sc-notes");
    const due = new Date(Date.now() + 7 * 86_400_000).toISOString();
    expect((await schedule(env.DB, entry, entry.version, due, actor(me))).ok).toBe(true);
    expect(await drain(id)).toBe("done");
    const after = await entryBySlug("sc-notes");
    expect(after.published_publication_id).toBeNull();
    expect(after.scheduled_for).toBe(due);
    await settleSite();
  });
});
