// What the renderer takes from the entries' texts. A large site's texts do not fit in memory together, so drawn texts
// are kept up to TEXT_LIMITS.drawnChars and drawn again when a page asks for one that was let go. The few facts lists
// show about a text (its reading time, its photos) are small and are kept for every entry.
//
// It also notes what a page reads that its plan cannot name in advance: the media its texts show, and the site's tags and
// newest posts, which only some themes show on every page
// (src/publisher/drawn.ts compares them before it uses a stored page again).

import { TEXT_LIMITS } from "../config";
import { photoSources, readBody } from "../content/body";
import { noteLabel } from "../content/note";
import { renderBody, type RenderedBody } from "./body";
import type { MediaInfo, PublicationData, PublicSupportLink } from "./input";
import type { MediaRef } from "./types";
import { videosInBody, type VideoServices } from "./videos";

/** What a text says about its entry. It follows from the text alone, so it holds for as long as the published copy does. */
export interface TextFacts extends Pick<RenderedBody, "onlyPhotos" | "readingMinutes" | "contents"> {
  /** The addresses of its photos, in order. */
  photos: string[];
  /** A note's opening words, which stand in for its title; empty for other entries. */
  noteTitle: string;
  videos: VideoServices;
}

/** Facts kept from one build to the next, by published copy, and whether a copy's text is at hand. */
export interface TextStore {
  factsOf(publicationId: string): TextFacts | null;
  keepFacts(publicationId: string, facts: TextFacts): void;
  /** False while the text of a published copy still has to be read; what is drawn without it is thrown away. */
  hasText(publicationId: string): boolean;
}

type Copy = PublicationData & { publicationId: string };

interface DrawnText {
  body: RenderedBody;
  reads: string[];
}

export const TAGS_READ = "tags";
/** Followed by a section's path: its newest posts. */
export const LATEST_READ = "latest:";
const MEDIA_READ = "media:";

export class EntryTexts {
  private readonly drawn = new Map<string, DrawnText>();
  private drawnChars = 0;
  private readonly facts = new Map<string, TextFacts>();
  private reads: Set<string> | null = null;

  constructor(
    private readonly byUrl: ReadonlyMap<string, MediaInfo>,
    private readonly pictureOf: (media: MediaInfo | undefined) => MediaRef | null,
    private readonly support: PublicSupportLink | null,
    private readonly store: TextStore | null,
  ) {}

  /** What the noted reads other than media give now, by read. */
  readonly values = new Map<string, () => string>();

  /** A picture by its address, for a drawing that shows it. */
  readonly picture = (url: string): MediaRef | null => {
    this.note(`${MEDIA_READ}${url}`);
    return this.pictureOf(this.byUrl.get(url));
  };

  note(read: string): void {
    this.reads?.add(read);
  }

  /** Runs a drawing and says what it read. */
  watch<T>(draw: () => T): { result: T; reads: string[] } {
    const outer = this.reads;
    this.reads = new Set();
    try {
      const result = draw();
      return { result, reads: [...this.reads] };
    } finally {
      this.reads = outer;
    }
  }

  /** What a noted read gives now, as text to compare. */
  valueOf(read: string): string {
    return this.values.get(read)?.() ?? JSON.stringify(this.byUrl.get(read.slice(MEDIA_READ.length)) ?? null);
  }

  /** The entry's text as HTML and as plain words. */
  bodyOf(copy: Copy, parsed?: ReturnType<typeof readBody>): RenderedBody {
    const known = this.drawn.get(copy.publicationId);
    let drawn = known;
    if (!drawn) {
      const { result, reads } = this.watch(() => renderBody(parsed ?? readBody(copy.body_json), this.picture, this.support, { copyButtons: copy.type === "note" }));
      drawn = { body: result, reads };
    }
    for (const read of drawn.reads) this.note(read);
    // A text drawn before may have been let go since; its drawing still holds.
    if (known || !this.isMissing(copy)) this.keep(copy.publicationId, drawn);
    return drawn.body;
  }

  /** The entry's facts when they are known without its text. */
  knownFacts(copy: Copy): TextFacts | null {
    const known = this.facts.get(copy.publicationId) ?? this.store?.factsOf(copy.publicationId) ?? null;
    if (known) this.facts.set(copy.publicationId, known);
    return known;
  }

  factsOf(copy: Copy): TextFacts {
    const known = this.knownFacts(copy);
    if (known) return known;
    const doc = readBody(copy.body_json);
    const { result: body } = this.watch(() => this.bodyOf(copy, doc));
    const facts: TextFacts = { onlyPhotos: body.onlyPhotos, readingMinutes: body.readingMinutes, contents: body.contents, photos: photoSources(doc), noteTitle: copy.type === "note" ? noteLabel(doc) : "", videos: videosInBody(doc) };
    if (this.isMissing(copy)) return facts;
    this.facts.set(copy.publicationId, facts);
    this.store?.keepFacts(copy.publicationId, facts);
    return facts;
  }

  private isMissing(copy: Copy): boolean {
    return this.store !== null && !this.store.hasText(copy.publicationId);
  }

  /** The most recently used is last, so the first ones go when the texts together grow too long. */
  private keep(publicationId: string, drawn: DrawnText): void {
    const sizeOf = ({ body }: DrawnText) => body.text.length + body.html.value.length;
    const before = this.drawn.get(publicationId);
    if (before) {
      this.drawnChars -= sizeOf(before);
      this.drawn.delete(publicationId);
    }
    this.drawn.set(publicationId, drawn);
    this.drawnChars += sizeOf(drawn);
    for (const [id, oldest] of this.drawn) {
      if (this.drawnChars <= TEXT_LIMITS.drawnChars || id === publicationId) break;
      this.drawn.delete(id);
      this.drawnChars -= sizeOf(oldest);
    }
  }
}
