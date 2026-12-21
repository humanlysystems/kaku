import { describe, expect, it } from "vitest";
import { call, postForm, signedInAs } from "./helpers";

const json = async <T>(response: Response): Promise<T> => (await response.json()) as T;

describe("maintenance mode", () => {
  it("stops admin changes and public forms until an owner turns it off", async () => {
    const owner = await signedInAs("restorer@site.example", "owner");
    const editor = await signedInAs("waiting-editor@site.example", "editor");

    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: editor })).status).toBe(403);
    expect((await call("/ctrl/api/maintenance/recovery", { method: "POST", cookie: owner })).status).toBe(409);

    const on = await call("/ctrl/api/maintenance", { method: "PUT", body: { on: true }, cookie: owner });
    expect(on.status).toBe(200);
    expect(await json<{ on: boolean }>(await call("/ctrl/api/maintenance", { cookie: editor }))).toMatchObject({ on: true });

    const refused = await call("/ctrl/api/entries", { body: { type: "post" }, cookie: editor });
    expect(refused.status).toBe(503);
    expect((await json<{ error: string }>(refused)).error).toBe("maintenance");
    expect((await call("/ctrl/api/entries", { cookie: editor })).status).toBe(200);
    expect((await postForm("/_kaku/forms/contact", { name: "A", email: "a@b.example", body: "Hi" })).status).toBe(503);

    const raised = await json<{ recoveryNumber: number }>(await call("/ctrl/api/maintenance/recovery", { method: "POST", cookie: owner }));
    expect(raised.recoveryNumber).toBeGreaterThan(0);

    expect((await call("/ctrl/api/maintenance", { method: "PUT", body: { on: false }, cookie: owner })).status).toBe(200);
    expect((await call("/ctrl/api/entries", { body: { type: "post" }, cookie: editor })).status).toBe(201);
  });
});
