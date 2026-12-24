// Copying an image from the old site: only public https addresses, no redirects, a byte cap counted
// while the body arrives, and the type read from the file's own bytes.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { IMPORT_LIMITS } from "../src/config";
import { copyImage, fetchableImageUrl } from "../src/import/media";
import { addUser } from "./helpers";
import { PIXEL_PNG } from "./import-fixtures";

const answer = (response: () => Response): typeof fetch => (async () => response()) as typeof fetch;

describe("image addresses", () => {
  it("allows public https addresses only", () => {
    expect(fetchableImageUrl("https://oldsite.example/a.jpg")?.href).toBe("https://oldsite.example/a.jpg");
    expect(fetchableImageUrl("http://oldsite.example/a.jpg")?.href).toBe("https://oldsite.example/a.jpg");
    for (const address of ["http://127.0.0.1/a.jpg", "ftp://oldsite.example/a.jpg", "https://localhost/a.jpg", "https://printer.local/a.jpg", "https://127.0.0.1/a.jpg", "https://10.0.0.8/a.jpg", "https://169.254.169.254/latest", "https://[::1]/a.jpg", "https://[fd00::1]/a.jpg", "https://user:pass@oldsite.example/a.jpg", "file:///etc/passwd", "zip:media/1.png"]) {
      expect(fetchableImageUrl(address), address).toBeNull();
    }
  });
});

describe("copying", () => {
  let userId = "";
  beforeAll(async () => {
    userId = await addUser("media-importer@example.com", "owner");
  });

  it("refuses a redirect instead of following it", async () => {
    const result = await copyImage(env, "https://oldsite.example/a.jpg", userId, answer(() => new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/" } })));
    expect(result).toEqual({ ok: false, reason: "refused" });
  });

  it("reports a missing image as not found", async () => {
    expect(await copyImage(env, "https://oldsite.example/a.jpg", userId, answer(() => new Response("no", { status: 404 })))).toEqual({ ok: false, reason: "not_found" });
  });

  it("stops reading a body past the size cap, whatever the headers say", async () => {
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    expect(await copyImage(env, "https://oldsite.example/a.jpg", userId, answer(() => new Response(big)))).toEqual({ ok: false, reason: "too_large" });
    const declared = answer(() => new Response("x", { headers: { "Content-Length": String(IMPORT_LIMITS.imageBytes + 1) } }));
    expect(await copyImage(env, "https://oldsite.example/a.jpg", userId, declared)).toEqual({ ok: false, reason: "too_large" });
  });

  it("refuses a file whose bytes are not an image, whatever its Content-Type", async () => {
    const html = answer(() => new Response("<html>not a picture</html>", { headers: { "Content-Type": "image/png" } }));
    expect(await copyImage(env, "https://oldsite.example/a.png", userId, html)).toEqual({ ok: false, reason: "not_image" });
  });

  it("reports a timeout as such", async () => {
    const slow = (async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as typeof fetch;
    expect(await copyImage(env, "https://oldsite.example/a.png", userId, slow)).toEqual({ ok: false, reason: "timeout" });
  });

  it("stores a real image in Media under the library", async () => {
    const result = await copyImage(env, "https://oldsite.example/uploads/pixel.png", userId, answer(() => new Response(PIXEL_PNG, { headers: { "Content-Type": "text/plain" } })));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.media.mime).toBe("image/png");
    expect(await env.MEDIA.head(result.media.r2_key)).not.toBeNull();
  });
});
