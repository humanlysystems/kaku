import { MEMORY } from "../config";
import { ByteCache } from "../lib/byte-cache";
import type { ReaderHead } from "./reader-index";
import type { BuildInput, PublicationData } from "../render/input";
import type { TextFacts, TextStore } from "../render/entry-text";
import { siteKey } from "./pointer";

// The head belongs to one request. Reuse its settings across routing,
// rendering and each chunk of a feed without retaining them in the isolate.
export function settingsOf(head: ReaderHead): BuildInput["settings"] {
  return head.parsedSettings ??= JSON.parse(head.settings);
}

interface Copy { id: string; data: PublicationData }
const copies = new ByteCache<Copy>(MEMORY.publications, 192, "publicationsBytes");
const facts = new ByteCache<TextFacts>(MEMORY.textFacts, 256, "textFactsBytes");

export function forgetReader(site: string) {
  if (!site) return;
  copies.deletePrefix(site + "/");
  facts.deletePrefix(site + "/");
}

// Keep a request-local reference while D1 validates the IDs. If a concurrent
// edit changed the public copy, SQL returns that copy in the same transaction.
// Neither a stale hit nor eviction during the read can change the answer.
export function cachedPublications(env: Env, slot: string, entries: string[]) {
  const prefix = siteKey(env) + "/" + slot + "/";
  const known = new Map<string, PublicationData>();
  for (const entry of entries) {
    const copy = copies.get(prefix + entry);
    if (copy) known.set(copy.id, copy.data);
  }
  return {
    known,
    remember(id: string, data: PublicationData, chars: number) {
      const key = prefix + data.entryId;
      copies.set(key, {id, data}, 2*(chars+key.length+id.length) + 2048);
    },
  };
}

export function textStore(env: Env, slot: string): TextStore {
  const prefix = siteKey(env) + "/" + slot + "/";
  return {
    factsOf: id => facts.get(prefix + id) ?? null,
    keepFacts: (id, value) => facts.set(prefix + id, value, 4*JSON.stringify(value).length + 2*(prefix.length + id.length) + 256),
    hasText: () => true,
  };
}
