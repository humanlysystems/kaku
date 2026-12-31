// What the Publisher remembers of the files it has drawn, in its own database, so that a build draws and stores only
// what is new. A file is looked up by a fingerprint of everything it is made from (PlannedFile.madeFrom, what all pages
// share, and the renderer itself), and by what it read while it was drawn. The same fingerprint and the same reads give the
// same bytes, whichever build drew them: the last one, one that stopped half-way, one for another theme, or one that
// prepared a theme nobody has saved yet.
//
// Everything here can be lost: the next build then draws every file again.

import { sha256Hex } from "../lib/crypto";
import type { TextFacts } from "../render/entry-text";
import type { PlannedFile } from "../render/site";
import { RENDERER_REVISION } from "../../themes/revision.generated";
import type { ListedObject } from "./version";

interface DrawnRow extends Record<string, SqlStorageValue> {
  key: string;
  reads: string;
}

/** What a page read while it was drawn, each with the value it got. */
export type ReadValues = [read: string, value: string][];

export interface DrawnPart {
  hash: string;
  /** In bytes. */
  length: number;
}

/** What a build remembers. */
export interface DrawnMemory {
  /** The stored object of a file, when what it read then still reads the same. */
  keyOf(fingerprint: string, valueOf: (read: string) => string): string | null;
  keepKey(fingerprint: string, key: string, reads?: ReadValues): void;
  partOf(publicationId: string, kind: string, madeFrom: string): DrawnPart | null;
  keepPart(publicationId: string, kind: string, madeFrom: string, part: DrawnPart, text: string): void;
  textOfPart(publicationId: string, kind: string): string;
  factsOf(publicationId: string): TextFacts | null;
  keepFacts(publicationId: string, facts: TextFacts): void;
  assetPathOf(source: string): string | null;
  keepAssetPath(source: string, path: string): void;
}

/** Fingerprints kept for one object: a setting that changes no page still gives every page a new one. */
const FINGERPRINTS_PER_OBJECT = 8;

const isSame = (reads: ReadValues, valueOf: (read: string) => string): boolean => reads.every(([read, value]) => valueOf(read) === value);

/** A memory for one drawing, for a site that is drawn whole. */
export function emptyMemory(): DrawnMemory {
  const keys = new Map<string, { key: string; reads: ReadValues }>();
  const parts = new Map<string, { madeFrom: string; part: DrawnPart; text: string }>();
  const facts = new Map<string, TextFacts>();
  const partName = (publicationId: string, kind: string) => `${kind}:${publicationId}`;
  return {
    keyOf(fingerprint, valueOf) {
      const known = keys.get(fingerprint);
      return known && isSame(known.reads, valueOf) ? known.key : null;
    },
    keepKey: (fingerprint, key, reads = []) => void keys.set(fingerprint, { key, reads }),
    partOf(publicationId, kind, madeFrom) {
      const known = parts.get(partName(publicationId, kind));
      return known?.madeFrom === madeFrom ? known.part : null;
    },
    keepPart: (publicationId, kind, madeFrom, part, text) => void parts.set(partName(publicationId, kind), { madeFrom, part, text }),
    textOfPart: (publicationId, kind) => parts.get(partName(publicationId, kind))?.text ?? "",
    factsOf: (publicationId) => facts.get(publicationId) ?? null,
    keepFacts: (publicationId, found) => void facts.set(publicationId, found),
    assetPathOf: () => null,
    keepAssetPath: () => undefined,
  };
}

export class DrawnFiles implements DrawnMemory {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS drawn_files (fingerprint TEXT PRIMARY KEY, key TEXT NOT NULL, reads TEXT NOT NULL, drawn_at INTEGER NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS drawn_files_key ON drawn_files (key);
      CREATE TABLE IF NOT EXISTS drawn_parts (publication_id TEXT, kind TEXT, made_from TEXT NOT NULL, hash TEXT NOT NULL, length INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (publication_id, kind)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS text_facts (publication_id TEXT PRIMARY KEY, revision TEXT NOT NULL, facts TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS asset_paths (source TEXT PRIMARY KEY, revision TEXT NOT NULL, path TEXT NOT NULL) WITHOUT ROWID;`);
  }

  keyOf(fingerprint: string, valueOf: (read: string) => string): string | null {
    const [row] = this.sql.exec<DrawnRow>("SELECT key, reads FROM drawn_files WHERE fingerprint = ?", fingerprint);
    return row && isSame(JSON.parse(row.reads) as ReadValues, valueOf) ? row.key : null;
  }

  keepKey(fingerprint: string, key: string, reads: ReadValues = []): void {
    this.sql.exec("INSERT INTO drawn_files (fingerprint, key, reads, drawn_at) VALUES (?, ?, ?, ?) ON CONFLICT (fingerprint) DO UPDATE SET key = excluded.key, reads = excluded.reads, drawn_at = excluded.drawn_at", fingerprint, key, JSON.stringify(reads), Date.now());
    this.sql.exec("DELETE FROM drawn_files WHERE key = ?1 AND fingerprint NOT IN (SELECT fingerprint FROM drawn_files WHERE key = ?1 ORDER BY drawn_at DESC LIMIT ?2)", key, FINGERPRINTS_PER_OBJECT);
  }

  /** For a site that is only compared: it may use all of this, and adds only what follows from the texts, since it stores no page. */
  forComparing(): DrawnMemory {
    const own = emptyMemory();
    return {
      ...own,
      keyOf: (fingerprint, valueOf) => this.keyOf(fingerprint, valueOf) ?? own.keyOf(fingerprint, valueOf),
      partOf: (publicationId, kind, madeFrom) => this.partOf(publicationId, kind, madeFrom) ?? own.partOf(publicationId, kind, madeFrom),
      factsOf: (publicationId) => this.factsOf(publicationId),
      keepFacts: (publicationId, facts) => this.keepFacts(publicationId, facts),
      assetPathOf: (source) => this.assetPathOf(source),
      keepAssetPath: (source, path) => this.keepAssetPath(source, path),
    };
  }

  /** Whether some file remembered here is in storage under this key. */
  isStored(key: string): boolean {
    return this.sql.exec("SELECT 1 FROM drawn_files WHERE key = ? LIMIT 1", key).toArray().length > 0;
  }

  /** True until the first build with this memory. */
  isEmpty(): boolean {
    return this.sql.exec("SELECT 1 FROM drawn_files LIMIT 1").toArray().length === 0;
  }

  /** Before an object is deleted, or once one is found missing, so that no later build lists it. */
  forgetKey(key: string): void {
    this.sql.exec("DELETE FROM drawn_files WHERE key = ?", key);
  }

  partOf(publicationId: string, kind: string, madeFrom: string): DrawnPart | null {
    const [row] = this.sql.exec<{ hash: string; length: number }>("SELECT hash, length FROM drawn_parts WHERE publication_id = ? AND kind = ? AND made_from = ?", publicationId, kind, madeFrom);
    return row ?? null;
  }

  keepPart(publicationId: string, kind: string, madeFrom: string, { hash, length }: DrawnPart, text: string): void {
    this.sql.exec("INSERT OR REPLACE INTO drawn_parts (publication_id, kind, made_from, hash, length, text) VALUES (?, ?, ?, ?, ?, ?)", publicationId, kind, madeFrom, hash, length, text);
  }

  textOfPart(publicationId: string, kind: string): string {
    return this.sql.exec<{ text: string }>("SELECT text FROM drawn_parts WHERE publication_id = ? AND kind = ?", publicationId, kind).one().text;
  }

  factsOf(publicationId: string): TextFacts | null {
    const [row] = this.sql.exec<{ facts: string }>("SELECT facts FROM text_facts WHERE publication_id = ? AND revision = ?", publicationId, RENDERER_REVISION);
    return row ? (JSON.parse(row.facts) as TextFacts) : null;
  }

  keepFacts(publicationId: string, facts: TextFacts): void {
    this.sql.exec("INSERT INTO text_facts (publication_id, revision, facts) VALUES (?, ?, ?) ON CONFLICT (publication_id) DO UPDATE SET revision = excluded.revision, facts = excluded.facts", publicationId, RENDERER_REVISION, JSON.stringify(facts));
  }

  assetPathOf(source: string): string | null {
    const [row] = this.sql.exec<{ path: string }>("SELECT path FROM asset_paths WHERE source = ? AND revision = ?", source, RENDERER_REVISION);
    return row?.path ?? null;
  }

  keepAssetPath(source: string, path: string): void {
    this.sql.exec("INSERT INTO asset_paths (source, revision, path) VALUES (?, ?, ?) ON CONFLICT (source) DO UPDATE SET revision = excluded.revision, path = excluded.path WHERE revision != excluded.revision OR path != excluded.path", source, RENDERER_REVISION, path);
  }

  /** Lets go of the words of entries that are no longer on the site. */
  keepOnly(publicationIds: ReadonlySet<string>): void {
    for (const table of ["drawn_parts", "text_facts"]) {
      const gone = this.sql.exec<{ id: string }>(`SELECT DISTINCT publication_id AS id FROM ${table}`).toArray().filter(({ id }) => !publicationIds.has(id));
      for (const { id } of gone) this.sql.exec(`DELETE FROM ${table} WHERE publication_id = ?`, id);
    }
  }
}

/** The names files are looked up by, for one plan. */
export async function fingerprints(shared: string): Promise<(path: string, file: PlannedFile) => Promise<string | null>> {
  const ofEveryPage = await fingerprintOf(RENDERER_REVISION, shared);
  return async (path, file) => (file.madeFrom ? fingerprintOf(file.immutable ? "" : file.pieces ? RENDERER_REVISION : ofEveryPage, path, file.contentType, file.madeFrom()) : null);
}

const fingerprintOf = (...parts: string[]): Promise<string> => sha256Hex(new TextEncoder().encode(parts.map((part) => `${part.length}:${part}`).join("")));

/** How a planned file is listed once it is stored. */
export const listedAs = (file: PlannedFile, key: string): ListedObject => ({ key, type: file.contentType, ...(file.immutable ? { immutable: true } : {}), ...(file.forms ? { forms: true } : {}), ...(file.analytics ? { analytics: true } : {}), ...(file.googleAnalytics ? { googleAnalytics: true } : {}) });
