// Admin review fixes drawn on a stand-in document (test/fake-dom.ts): a cleared Published date never
// publishes the old one, every writer dates in the site's time zone, a Photo post's first photo stands
// in for its cover (PublishFormatPhoto mockup), and links to a note, from the dashboard or a comment,
// open the Notes screen.

import { beforeAll, describe, expect, it } from "vitest";
import { type FakeElement, FakeEvent, installFakeDocument } from "./fake-dom";

installFakeDocument();
let session: typeof import("#admin/session")["session"];
let schedule: typeof import("#admin/components/editor-schedule");
let when: typeof import("#admin/components/editor-publish-when");
let publish: typeof import("#admin/components/editor-publish");
let links: typeof import("#admin/components/entry-links");
let comments: typeof import("#admin/components/messages-comments");

beforeAll(async () => {
  [{ session }, schedule, when, publish, links, comments] = await Promise.all([
    import("#admin/session"),
    import("#admin/components/editor-schedule"),
    import("#admin/components/editor-publish-when"),
    import("#admin/components/editor-publish"),
    import("#admin/components/entry-links"),
    import("#admin/components/messages-comments"),
  ]);
});

const ZONE = { zone: "Europe/London", isSite: true };

describe("a published post's date", () => {
  it("says the address stays only while it does", () => {
    const field = when.publishedDateField("2026-03-14T08:30:00.000Z", ZONE, "yoursite.example/a");
    const text = () => (field.element as FakeElement).textContent;
    expect(text()).toContain("Its address stays the same: yoursite.example/a.");
    field.addressIs(null);
    expect(text()).not.toContain("address");
    expect(text()).toContain("moves the post to its new place in lists and the feed.");
  });

  it("refuses to publish while the date is cleared, and shows the field's error", () => {
    const field = when.publishedDateField("2026-03-14T08:30:00.000Z", ZONE, "yoursite.example/a");
    const element = field.element as FakeElement;
    const date = element.querySelector("input")!;
    const error = element.querySelector("span.field-error")!;
    expect(error.hidden).toBe(true);
    date.value = "";
    date.dispatchEvent(new FakeEvent("input"));
    expect(field.changedTo()).toBeUndefined();
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe(when.INVALID_DATE_MESSAGE);
    expect(date.getAttribute("aria-invalid")).toBe("true");
    const action = publish.mainAction({ entry: { type: "post", status: "published" } }, { when: null, dated: field });
    expect(action.send()).toBeNull();
  });

  it("publishes an unchanged date as no change", () => {
    const action = publish.mainAction({ entry: { type: "post", status: "published" } }, { when: null, dated: { changedTo: () => null } });
    expect(action.send()).toEqual({ scheduledFor: null, publishedAt: null });
  });
});

describe("the time zone of publishing dates", () => {
  it("is the site's for an author, who cannot open Settings", async () => {
    session.me = { role: "author" };
    session.siteTimeZone = "Asia/Tokyo";
    expect(await schedule.scheduleZone()).toEqual({ zone: "Asia/Tokyo", isSite: true });
    expect(schedule.zoneHintText({ zone: "Asia/Tokyo", isSite: true })).toBe("Site time zone: Asia/Tokyo.");
    session.me = { role: "owner" };
    expect(schedule.zoneHintText({ zone: "Asia/Tokyo", isSite: true })).toBe("Site time zone: Asia/Tokyo. Change it in Settings › General.");
    session.me = null;
    session.siteTimeZone = null;
  });
});

describe("a Photo post's cover in the publish step", () => {
  const photoPost = { entry: { type: "post", status: "draft" }, draft: { fields: { format: "photo" } }, firstPhoto: () => "/media/harbour.jpg" };

  it("shows the first photo as the cover when none is chosen", () => {
    const [image, label] = publish.coverStandIn(photoPost) as FakeElement[];
    expect(image!.getAttribute("src")).toBe("/media/harbour.jpg");
    expect(image!.getAttribute("alt")).toBe("Cover: photo 1 of the post");
    expect(label!.textContent).toBe("Photo 1 · used as the cover");
    expect((publish.coverStandIn({ ...photoPost, draft: { fields: {} } }) as FakeElement[])[0]!.classList.contains("ed-cover-empty")).toBe(true);
  });

  it("says how lists and feeds use a photo post", () => {
    expect(publish.previewNote(photoPost)).toBe("A photo post shows as its cover in lists, or its first photo when it has none, with no excerpt. The excerpt, if you write one, is used in feeds and link previews.");
    expect(publish.previewNote({ ...photoPost, draft: { fields: {} } })).toMatch(/^The preview title and description change search results/);
  });
});

describe("links to an entry", () => {
  it("open a note in the Notes screen's box, named by its text", () => {
    expect(links.entryEditPath("note", "n1")).toBe("/notes?edit=n1");
    expect(links.entryEditPath("project", "p1")).toBe("/projects/p1");
    expect(links.entryLinkText("note", "")).toBe("Empty note");
    expect(links.entryLinkText("post", "")).toBe("Untitled");
  });

  it("from a comment in Messages, open a note in the Notes screen and a post in its editor", () => {
    const base = { entryPath: "/x", parentId: null, name: "Noor", email: "", body: "Lovely.", status: "waiting" as const, spamScore: null, firstFromPerson: true, createdAt: "2026-12-20T09:00:00.000Z", byUser: false };
    const linkOf = (card: unknown) => (card as FakeElement).querySelector(".cm-meta")!.querySelector("a")!;
    const onNote = linkOf(comments.commentCard({ ...base, id: "c1", entryId: "n1", entryType: "note", entryTitle: "A heron on the canal" }, () => {}));
    expect(onNote.getAttribute("href")).toMatch(/\/notes\?edit=n1$/);
    expect(onNote.textContent).toBe("A heron on the canal");
    const onPost = linkOf(comments.commentCard({ ...base, id: "c2", entryId: "p1", entryType: "post", entryTitle: "" }, () => {}));
    expect(onPost.getAttribute("href")).toMatch(/\/posts\/p1$/);
    expect(onPost.textContent).toBe("Untitled");
    // A deleted entry has no type; the link keeps the post editor's address it always had.
    const onGone = linkOf(comments.commentCard({ ...base, id: "c3", entryId: "g1", entryType: null, entryTitle: "" }, () => {}));
    expect(onGone.getAttribute("href")).toMatch(/\/posts\/g1$/);
  });
});
