import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { settleSite } from "./helpers";
import { randomDigits, base64UrlDecode, base64UrlEncode, constantTimeEqual, randomId } from "../src/lib/crypto";
import { escapeHtml, escapeText, html, jsonForScript, raw, safeUrl } from "../src/lib/html";
import { isReservedPath, normalizePath, PathError, slugify } from "../src/lib/paths";
import { Router } from "../src/http/router";
import { ipPrefix } from "../src/http/request";
import { MINUTE_MS, RATE_LIMITS } from "../src/config";
import { type Limiter, limitKey, rateLimit } from "../src/limiter";

describe("escapeText", () => {
  it.each(["Bread & <butter>", "", "Internationalisatio", "ゆっくりとした朝に読むための長い長い文章をここに書いておきます", "ข้อความภาษาไทยที่ไม่มีช่องว่างระหว่างคำเลยสักนิด"])("writes ordinary text as it is: %s", (text) => {
    expect(escapeText(text)).toBe(escapeHtml(text));
  });

  it("gives a very long word places to break, and nothing around it", () => {
    expect(escapeText("On Donaudampfschifffahrt & more")).toBe("On Donaudam<wbr>pfschiff<wbr>fahrt &amp; more");
    expect(escapeText(`<b>${"a".repeat(20)}"`)).toBe('&lt;b&gt;aaaaa<wbr>aaaaaaaa<wbr>aaaaaaa&quot;');
  });

  it("keeps accents and joined emoji whole", () => {
    const pieces = (text: string) => escapeText(text).split("<wbr>");
    expect(pieces("e\u0301".repeat(20)).slice(0, -1)).toEqual(Array.from({ length: 2 }, () => "e\u0301".repeat(8)));
    expect(pieces("\u{1F469}\u200D\u{1F33E}".repeat(20)).every((piece) => !/^\u200D|\u200D$/u.test(piece))).toBe(true);
  });
});

describe("normalizePath", () => {
  it("lowercases, decodes once, collapses slashes and drops the trailing slash", () => {
    expect(normalizePath("/Blog//Notes%20On/")).toBe("/blog/notes on");
    expect(normalizePath("%2Fabout")).toBe("/about");
    expect(normalizePath("/caf\u0065\u0301")).toBe("/caf\u00e9");
  });
  it("refuses dot segments, backslashes and control characters", () => {
    for (const bad of ["/a/../b", "/./x", "/a\\b", "/a%00b", "/%E0%A4%A", "/%2563trl"]) expect(() => normalizePath(bad)).toThrow(PathError);
  });
});

describe("reserved paths", () => {
  it("covers the admin, media and generated files", () => {
    for (const path of ["/ctrl", "/ctrl/api/x", "/media/a.jpg", "/sitemap.xml", "/secret-admin"]) expect(isReservedPath(path, "/secret-admin")).toBe(true);
    expect(isReservedPath("/control", "/ctrl")).toBe(false);
  });
});

describe("slugify", () => {
  it("builds lowercase hyphenated slugs", () => {
    expect(slugify("Notes on Slow Mornings!", 120)).toBe("notes-on-slow-mornings");
    expect(slugify("Café déjà vu", 120)).toBe("cafe-deja-vu");
    expect(slugify("!!!", 120)).toBe("untitled");
  });
});

describe("html escaping", () => {
  it("escapes interpolated values and keeps SafeHtml", () => {
    expect(String(html`<p title="${'"x" <y>'}">${"<script>"}${raw("<b>ok</b>")}</p>`)).toBe('<p title="&quot;x&quot; &lt;y&gt;">&lt;script&gt;<b>ok</b></p>');
  });
  it("allows only site paths and http, https and mailto URLs", () => {
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl(" JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeUrl("//evil.example")).toBeNull();
    expect(safeUrl("/\\evil.example")).toBeNull();
    expect(safeUrl("data:text/html,x")).toBeNull();
    for (const sneaky of ["/\t/evil.example", "/\n\\evil.example", "/\r\\evil.example"]) expect(safeUrl(sneaky)).toBeNull();
    expect(safeUrl("/about")).toBe("/about");
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeUrl("mailto:a@example.com")).toBe("mailto:a@example.com");
  });
  it("keeps JSON-LD from closing its script tag", () => expect(String(jsonForScript({ a: "</script>" }))).not.toContain("</script>"));
});

describe("crypto helpers", () => {
  it("makes 32-hex-character ids and fixed-length codes", () => {
    expect(randomId()).toMatch(/^[0-9a-f]{32}$/);
    expect(randomDigits(6)).toMatch(/^\d{6}$/);
  });
  it("round-trips base64url", () => {
    const bytes = new Uint8Array([0, 250, 251, 252, 253, 254, 255]);
    expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes);
    expect(() => base64UrlDecode("a+b")).toThrow();
  });
  it("compares in constant time", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("router", () => {
  it("matches params and reports a wrong method", () => {
    const router = new Router<null>().get("/posts/:id", () => new Response("ok"));
    const match = router.match("GET", "/posts/abc");
    expect(match && match !== "method_not_allowed" ? match.params : null).toEqual({ id: "abc" });
    expect(router.match("POST", "/posts/abc")).toBe("method_not_allowed");
    expect(router.match("GET", "/posts/%E0%A4%A")).toBeNull();
  });
});

describe("ipPrefix", () => {
  it("keeps the /24 or /48 only", () => {
    expect(ipPrefix("203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
    expect(ipPrefix("2001:db8::1")).toBe("2001:db8:0::/48");
    expect(ipPrefix("::1")).toBe("0:0:0::/48");
    expect(ipPrefix("2001:0db8:0000:0:0:0:0:1")).toBe("2001:db8:0::/48");
    expect(ipPrefix("not-an-ip")).toBe("");
  });
});

describe("Limiter", () => {
  it("refuses once a subject passes its window and keeps counting every subject", async () => {
    for (let attempt = 0; attempt < RATE_LIMITS.comment.limit; attempt++) expect(await rateLimit(env, "comment", [{ ip: "2001:db8:1:2::5" }, { email: `m${attempt}@x.example` }])).toBe(true);
    // Another address in the same /64 shares the window.
    expect(await rateLimit(env, "comment", [{ ip: "2001:db8:1:2::9" }, { email: "new@x.example" }])).toBe(false);
    expect(await rateLimit(env, "comment", [{ ip: "2001:db8:1:3::9" }, { email: "other@x.example" }])).toBe(true);
  });
  it("pauses sign-in codes for 30 minutes from the third, then starts afresh", async () => {
    const { limit, windowMs } = RATE_LIMITS.codeRequest;
    const limiter = env.LIMITER.getByName("pause-test") as DurableObjectStub<Limiter>;
    // Times just ahead of now, so the object's own alarm never clears the count mid-test.
    const start = Date.now();
    const at = async (minutes: number) => (await limiter.hit(limit, windowMs, true, start + minutes * MINUTE_MS)).allowed;
    expect([await at(0), await at(20), await at(25), await at(31), await at(54)]).toEqual([true, true, true, false, false]);
    expect([await at(56), await at(57), await at(58), await at(59)]).toEqual([true, true, true, false]);
  });
  it("counts an email in its normalized form", () => {
    expect(limitKey({ email: " Victim@X.example " })).toBe(limitKey({ email: "victim@x.example" }));
    expect(limitKey({ ip: "2001:db8::1" })).toBe("ip6:2001:db8:0:0::/64");
  });
});

describe("schema", () => {
  it("applies every migration", async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
    const names = results.map((row) => row.name);
    await expect(env.DB.prepare("INSERT INTO audit_log (id, action, outcome, at) VALUES ('a', 'x', 'done', 'now')").run()).resolves.toBeTruthy();
    await expect(env.DB.prepare("UPDATE audit_log SET action = 'y' WHERE id = 'a'").run()).rejects.toThrow();
    for (const table of ["entries", "path_owners", "site_ops", "publish_jobs", "passkeys", "sessions", "comments", "audit_log"]) expect(names).toContain(table);
  });
});

describe("worker", () => {
  it("answers at every address Cloudflare sends it", async () => {
    expect((await exports.default.fetch("https://kaku.example.workers.dev/ctrl")).status).toBe(200);
  });
  it("routes the admin on the normalized path", async () => {
    expect((await exports.default.fetch("http://localhost//CTRL/")).headers.get("X-Robots-Tag")).toBe("noindex");
  });
  it("sends the admin headers on the admin path", async () => {
    const response = await exports.default.fetch("http://localhost/ctrl");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
  it("sends the public headers on a missing page", async () => {
    // A new install's first visit asks for its first site version; the theme's 404 page comes from it.
    await exports.default.fetch("http://localhost/");
    await settleSite();
    const response = await exports.default.fetch("http://localhost/nope");
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Security-Policy")).toContain("youtube-nocookie");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
