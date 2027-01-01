import { expect, it } from "vitest";
import { plainExcerpt } from "../src/lib/excerpt";
import { searchTools } from "../src/search/tools";
import { RenderCapacity } from "../src/lib/render-capacity";
import { ByteCache } from "../src/lib/byte-cache";
import { readCapped } from "../src/media/store";
import { ZipWriter } from "../src/export/zip";
import { themeFor, bundledName } from "../themes";
import { THEME_NAMES } from "../src/db/settings";

it("preserves excerpts and term order when a long article exceeds both limits", () => {
  const tools = searchTools();
  const texts = [
    "   Whole   words.\n\t",
    "  A  ".repeat(20_000) + " Rareword",
    "X".repeat(150_000) + " followed by a sentence",
    "Résumé café’s running run studies  日本語  ".repeat(200),
  ];
  for (const text of texts) {
    const line = text.replace(/\s+/g, " ").trim();
    for (const n of [1, 8, 20, 80, 256]) {
      const cut = line.slice(0, n);
      const expected = line.length <= n ? line : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)) + "…";
      expect(plainExcerpt(text, n)).toBe(expected);
      const stems = new Set(tools.wordsOf(text).slice(0, n).map(tools.stemWord));
      expect(tools.stemsOf(text, n)).toBe([...stems].join(" "));
    }
  }
});

it("charges replacement exactly once, evicts on bytes and count, and rejects oversized entries", () => {
  const cache = new ByteCache<number>(12, 2);
  cache.set("a", 1, 5);
  cache.set("b", 2, 5);
  expect(cache.get("a")).toBe(1);
  cache.set("c", 3, 2);
  expect(cache.get("b")).toBeUndefined();
  cache.set("c", 4, 8);
  expect(cache.get("a")).toBeUndefined();
  expect(cache.bytes).toBe(8);
  cache.set("c", 5, 13);
  expect(cache.bytes).toBe(0);
  cache.set("first/x", 6, 3);
  cache.set("second/x", 7, 4);
  cache.deletePrefix("first/");
  expect(cache.bytes).toBe(4);
  expect(cache.get("second/x")).toBe(7);
});

it("loads each bundled template by name and can evict and reload the original", async () => {
  const first = await themeFor("minimal");
  for (const name of THEME_NAMES) expect(bundledName(await themeFor(name))).toBe(name);
  const again = await themeFor("minimal");
  expect(again).not.toBe(first);
  expect(again.manifest).toEqual(first.manifest);
});

it("counts actual upload bytes with absent, inaccurate and oversize declared lengths", async () => {
  function source() {
    return new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(Uint8Array.of(1, 2));
        c.enqueue(Uint8Array.of(3));
        c.close();
      },
    });
  }
  for (const hint of [null, "1", "2", "3", "4", "999999999"]) {
    expect(await readCapped(source(), 4, hint)).toEqual(Uint8Array.of(1, 2, 3));
    await expect(readCapped(source(), 2, hint)).rejects.toThrow(/at most/);
  }
});

it("writes the same central directory when it spans multiple temporary blocks", async () => {
  const parts: Uint8Array[] = [];
  const archive = async (spill: boolean) => {
    const chunks: Uint8Array[] = [];
    const zip = new ZipWriter(
      new WritableStream<Uint8Array>({
        write(chunk) {
          chunks.push(chunk);
        },
      }).getWriter(),
      0,
      spill
        ? {
            async put(i, bytes) {
              parts[i] = bytes;
            },
            async get(i) {
              return parts[i]!;
            },
          }
        : undefined,
    );
    for (let i = 0; i < 135; i++) await zip.add("a".repeat(4096) + i, Uint8Array.of(i), new Date(2025, 1, 1));
    await zip.finish();
    const data = new Uint8Array(zip.bytesWritten);
    let at = 0;
    for (const chunk of chunks) {
      data.set(chunk, at);
      at += chunk.byteLength;
    }
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))];
  };
  expect(await archive(true)).toEqual(await archive(false));
  expect(parts.length).toBeGreaterThan(1);
});

it("limits active renders and releases slots on a failure or an aborted wait", async () => {
  const gate = new RenderCapacity(1, "test");
  let release!: () => void;
  const held = gate.run(() => new Promise<void>(resolve => { release = resolve; }));
  const abort = new AbortController();
  const waiting = gate.run(async () => "unexpected", abort.signal);
  abort.abort();
  await expect(waiting).rejects.toThrow();
  let entered = false;
  const next = gate.run(async () => { entered = true; throw Error("draw failed"); });
  expect(entered).toBe(false);
  release();
  await held;
  await expect(next).rejects.toThrow("draw failed");
  expect(await gate.run(async () => 7)).toBe(7);
});
