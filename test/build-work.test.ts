// How a build uses storage: pages go up several at a time, each once, and a failed one ends the build.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PUBLISH } from "../src/config";
import { assetLoader, listedKeys, objectStore, readBuildInput, readVersionList, storeVersion } from "../src/publisher/build";
import { type BuildSource, drawSite } from "../src/publisher/draw";
import { emptyMemory } from "../src/publisher/drawn";
import type { BuildInput } from "../src/render/input";
import { plain } from "./body";

const POSTS = 40;

const siteOf = async (): Promise<BuildInput> => ({
  ...(await readBuildInput(env)),
  entries: Array.from({ length: POSTS }, (_, n) => ({
    entryId: `post-${n}`, publicationId: `publication-${n}`, type: "post", path: `/post-${n}`, section: "/blog", title: `Post ${n}`, subtitle: "", body_json: plain(`Day ${n}`), excerpt: "", cover_media_id: null,
    seo_title: "", seo_description: "", preview_title: "", preview_description: "", fields_json: "{}", pinned: 0, menu_order: 0, tags: [], category: null, author: "Writer", published_at: new Date(Date.UTC(2026, 0, 1 + n)).toISOString(), updated_at: "2026-03-01T00:00:00.000Z",
  })),
});

/** The site's storage, noting what is asked of it. The write numbered `failsAt` is refused. */
function watchedStorage(failsAt = Infinity) {
  const seen = { writes: [] as string[], heads: 0, atOnce: 0, mostAtOnce: 0, unfinished: () => seen.atOnce };
  const MEDIA = new Proxy(env.MEDIA, {
    get(bucket, name) {
      if (name === "head") return (key: string) => ((seen.heads += 1), bucket.head(key));
      if (name !== "put") return Reflect.get(bucket, name);
      return async (key: string, ...rest: [never, never]) => {
        seen.writes.push(key);
        seen.mostAtOnce = Math.max(seen.mostAtOnce, (seen.atOnce += 1));
        const isRefused = seen.writes.length === failsAt;
        try {
          await new Promise((resolve) => setTimeout(resolve, isRefused ? 0 : 2));
          if (isRefused) throw new Error("Storage is full.");
          return await bucket.put(key, ...rest);
        } finally {
          seen.atOnce -= 1;
        }
      };
    },
  });
  return { seen, env: { ...env, MEDIA } as Env };
}

/** A source whose texts are all at hand. */
const allRead = (input: BuildInput): BuildSource => ({ input, sizeOf: () => 0, hasText: () => true, read: async () => undefined, takeMissing: () => [], release: () => undefined });

async function build(watched: Env, id: string, input: BuildInput, checkRunner = () => undefined as void) {
  const objects = objectStore(watched, (hash) => hash, () => false);
  const drawn = await drawSite({ source: allRead(input), loadAsset: assetLoader(env), memory: emptyMemory(), objects, checkRunner });
  return storeVersion(watched, id, input, drawn!, objects, null, checkRunner);
}

describe("storing a site version", () => {
  it("stores pages several at a time, each once, and asks for none of them again", async () => {
    const { seen, env: watched } = watchedStorage();
    const list = await build(watched, "work-all", await siteOf());
    expect(seen.mostAtOnce).toBe(PUBLISH.uploadsAtOnce);
    expect(new Set(seen.writes).size).toBe(seen.writes.length);
    expect(seen.heads).toBe(0);
    expect(await readVersionList(env, "work-all")).toEqual(list);
    const stored = await Promise.all(listedKeys(list).map((key) => env.MEDIA.head(key)));
    expect(stored.every(Boolean)).toBe(true);
  });

  it("ends when a page cannot be stored: nothing is still being written, and no list names it", async () => {
    const { seen, env: watched } = watchedStorage(10);
    await expect(build(watched, "work-full", await siteOf())).rejects.toThrow("Storage is full.");
    expect(seen.unfinished()).toBe(0);
    expect(seen.writes.length).toBeLessThan(10 + PUBLISH.uploadsAtOnce);
    expect(await readVersionList(env, "work-full")).toBeNull();
  });

  it("stops when the Publisher's lease passes to another runner", async () => {
    const { seen, env: watched } = watchedStorage();
    await expect(build(watched, "work-lost", await siteOf(), () => {
      if (seen.writes.length > 12) throw new Error("The lease passed.");
    })).rejects.toThrow("The lease passed.");
    expect(seen.unfinished()).toBe(0);
    expect(seen.writes.length).toBeLessThan(13 + PUBLISH.uploadsAtOnce);
  });
});
