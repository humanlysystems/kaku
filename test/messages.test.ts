import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { subjectAndText } from "#admin/components/messages-format";
import { call, signedInAs } from "./helpers";

interface MessageList {
  messages: { id: string; name: string; status: string }[];
  counts: Record<string, number>;
}

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

async function addMessage(name: string, body: string, status: string, translated: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO messages (id, name, email, email_hash, body, body_translated, status, created_at, ip_hash) VALUES (?, ?, ?, 'h', ?, ?, ?, ?, 'ip')")
    .bind(id, name, `${name.toLowerCase()}@mail.example`, body, translated, status, new Date().toISOString())
    .run();
  return id;
}

describe("the subject of a message", () => {
  it("is the first line, and the text keeps a line that is all there is or a whole paragraph", () => {
    expect(subjectAndText("The ridge walk\n\nWhich path?\nThe left one?")).toEqual({ subject: "The ridge walk", text: "Which path?\nThe left one?" });
    expect(subjectAndText("Thanks!")).toEqual({ subject: "Thanks!", text: "Thanks!" });
    const paragraph = "Long words. ".repeat(20).trim();
    expect(subjectAndText(`${paragraph}\n\nMore.`)).toEqual({ subject: paragraph, text: `${paragraph}\n\nMore.` });
  });
});

describe("messages inbox", () => {
  it("says whose AI model translated a message", async () => {
    const cookie = await signedInAs("inbox-translated@site.example", "editor");
    const id = await addMessage("Iker", "Hola", "new", "Hello");
    await env.DB.prepare("UPDATE messages SET translated_by = 'claude' WHERE id = ?").bind(id).run();
    const { messages } = await json<{ messages: { id: string; translated_by: string | null }[] }>(await call("/ctrl/api/messages?q=Iker", { cookie }));
    expect(messages).toEqual([expect.objectContaining({ id, translated_by: "claude" })]);
  });

  it("lists by folder, searches name, address and text, and escapes wildcards", async () => {
    const cookie = await signedInAs("inbox@site.example", "editor");
    await addMessage("Pia", "A question about the ridge walk", "new");
    await addMessage("Omar", "Hola", "read", "Hello from the coast");
    await addMessage("Spammy", "Buy 100% now", "spam");

    const inbox = await json<MessageList>(await call("/ctrl/api/messages?q=ridge", { cookie }));
    expect(inbox.messages.map((message) => message.name)).toEqual(["Pia"]);
    expect((await json<MessageList>(await call("/ctrl/api/messages?q=coast", { cookie }))).messages.map((message) => message.name)).toEqual(["Omar"]);
    expect((await json<MessageList>(await call("/ctrl/api/messages?q=omar%40mail", { cookie }))).messages.map((message) => message.name)).toEqual(["Omar"]);
    // Spam stays out of the inbox search, and a % in the search is a literal character.
    expect((await json<MessageList>(await call("/ctrl/api/messages?q=100%25", { cookie }))).messages).toEqual([]);
    expect((await json<MessageList>(await call("/ctrl/api/messages?status=spam&q=100%25", { cookie }))).messages.map((message) => message.name)).toEqual(["Spammy"]);
    const percent = await json<MessageList>(await call("/ctrl/api/messages?q=%25", { cookie }));
    expect(percent.messages.some((message) => message.name === "Pia" || message.name === "Omar")).toBe(false);
  });

  it("marks, moves and deletes a message, and keeps authors out", async () => {
    const cookie = await signedInAs("inbox-owner@site.example", "owner");
    const id = await addMessage("Lee", "Thanks for the notes", "new");
    expect((await call(`/ctrl/api/messages/${id}`, { method: "PUT", body: { status: "read" }, cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/messages/${id}`, { method: "PUT", body: { status: "archived" }, cookie })).status).toBe(200);
    const archived = await json<MessageList>(await call("/ctrl/api/messages?status=archived", { cookie }));
    expect(archived.messages.some((message) => message.id === id)).toBe(true);
    // Someone whose list still shows it as new opens it: that marks a message read, and moves none.
    expect((await call(`/ctrl/api/messages/${id}`, { method: "PUT", body: { status: "read" }, cookie })).status).toBe(200);
    expect(await env.DB.prepare("SELECT status FROM messages WHERE id = ?").bind(id).first()).toEqual({ status: "archived" });
    expect((await call(`/ctrl/api/messages/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await call(`/ctrl/api/messages/${id}`, { method: "DELETE", cookie })).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'message_deleted' AND target = ?").bind(id).first()).toEqual({ n: 1 });

    const author = await signedInAs("inbox-author@site.example", "author");
    expect((await call("/ctrl/api/messages", { cookie: author })).status).toBe(403);
  });
});
