import { describe, expect, it } from "vitest";
import { type DraftField, type DraftPage, FORM_DRAFT_SCRIPT, runFormDraftScript } from "../src/lib/form-draft-script";
import { noticeIds } from "../src/render/comments";

const field = (name: string, type = "text", value = "", checked = false): DraftField => ({ name, type, value, checked });

/** One tab: its storage lasts from page to page, and `open` draws the form afresh each time. */
function tab(storageWorks = true) {
  const stored = new Map<string, string>();
  const refuse = () => {
    throw new Error("storage refused");
  };
  const sessionStorage: DraftPage["sessionStorage"] = storageWorks
    ? { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) }
    : { getItem: refuse, setItem: refuse, removeItem: refuse };
  const open = (pathname: string, hash = "") => {
    const fields = { name: field("name"), body: field("body", "textarea"), top: field("parent_id", "radio", "", true), reply: field("parent_id", "radio", "c1"), trap: field("website"), token: field("cf-turnstile-response", "hidden") };
    let send = () => {};
    const form = { id: "comment-form", elements: Object.values(fields), addEventListener: (_type: "submit", listener: () => void) => void (send = listener) };
    runFormDraftScript({ document: { querySelectorAll: () => [form] }, location: { pathname, hash }, sessionStorage });
    return { ...fields, send: () => send() };
  };
  return { stored, open };
}

describe("keeping what a visitor typed", () => {
  it("puts the text and the reply back once after a refusal, and never the Turnstile token", () => {
    const { stored, open } = tab();
    const page = open("/a-post");
    Object.assign(page.name, { value: "Sam" });
    Object.assign(page.body, { value: "A long comment" });
    Object.assign(page.token, { value: "secret-token" });
    page.top.checked = false;
    page.reply.checked = true;
    page.send();
    expect([...stored.values()].join()).not.toContain("secret-token");

    const again = open("/a-post", `#${noticeIds.commentError("turnstile_failed")}`);
    expect([again.name.value, again.body.value, again.top.checked, again.reply.checked]).toEqual(["Sam", "A long comment", false, true]);
    expect(stored.size).toBe(0);
  });

  it("drops the copy once the form went through", () => {
    for (const id of [noticeIds.commentSent, noticeIds.commentWaiting, noticeIds.messageSent]) {
      const { stored, open } = tab();
      const page = open("/a-post");
      page.body.value = "Sent";
      page.send();
      expect(open("/a-post", `#${id}`).body.value, id).toBe("");
      expect(stored.size, id).toBe(0);
    }
  });

  it("keeps one page's text off another, and works when the browser refuses storage", () => {
    const { open } = tab();
    const page = open("/a-post");
    page.body.value = "For this post";
    page.send();
    expect(open("/other-post").body.value).toBe("");
    expect(() => tab(false).open("/a-post").send()).not.toThrow();
  });

  it("sends the browser the same function with nothing to import", () => {
    expect(FORM_DRAFT_SCRIPT).toContain("kaku-draft:");
    expect(FORM_DRAFT_SCRIPT).not.toMatch(/__vite|import/);
  });
});
