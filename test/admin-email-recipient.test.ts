// Settings › Email: "Deliver messages to" when the list of people does not arrive.

import { beforeAll, expect, it, vi } from "vitest";
import { type FakeElement, installFakeDocument } from "./fake-dom";

const { body: page } = installFakeDocument();
Object.assign((globalThis as unknown as { document: object }).document, { querySelector: (selector: string) => page.querySelector(selector), querySelectorAll: () => [] });
Object.assign(globalThis, { location: { pathname: "/ctrl/settings/email", search: "", origin: "https://site.example" } });

let email: typeof import("#admin/components/settings-email");
beforeAll(async () => {
  email = await import("#admin/components/settings-email");
});

it("says that the people could not be loaded, and keeps the saved choice for the next save", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init: { method: string; body?: string }) => {
    if (init.method === "PUT") return sent.push(JSON.parse(init.body!)), Response.json({ live: true });
    if (path.endsWith("/users")) throw new TypeError("Load failed");
    return Response.json({ month: "2026-12", messages: 0, spam: 0, codesSent: 0 });
  });
  const saved = { contactForm: true, notifyUserId: "someone", translateMessages: false };
  const tab = email.emailTab({ settings: { email: saved }, mailFrom: "site@site.example" });
  const form = tab.element as unknown as FakeElement;
  page.append(form);
  await vi.waitFor(() => expect(page.textContent).toContain("The list of people could not be loaded. Reload the page to try again."));
  form.querySelector("input")!.checked = false;
  await tab.save(form.querySelector("select") as never);
  expect(sent).toEqual([expect.objectContaining({ contactForm: false })]);
  expect(sent[0]).not.toMatchObject({ notifyUserId: null });
});
