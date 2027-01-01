// The words and matching behind site search (SettingsReadingSearch mockup). The Worker's /search page
// and the live search script in the reader's browser run this same code: the script carries it as
// text (src/search/script.ts), so a query finds the same entries in both places.
//
// Everything sits inside searchTools so that it can be written into the script as it is: it refers to
// nothing outside itself.

/** One entry in the index file built into each site version (/search-index.json). */
export interface SearchIndexEntry {
  /** Title. */
  t: string;
  /** Path. */
  p: string;
  /** Section label as the results list shows it, such as "Writing", "Page" or "Projects". */
  s: string;
  /** Date as the site writes it; empty for pages and projects. */
  d: string;
  /** Excerpt. */
  e: string;
  /** The stems of the title and text, each once, separated by spaces. */
  w: string;
}

export interface SearchIndex {
  /** Format version, so a reader can tell an index it does not understand. */
  v: 1;
  /** The kinds of entry it covers: post, page, project. */
  c: ("post" | "page" | "project")[];
  entries: SearchIndexEntry[];
}

export interface SearchLimitsForTools {
  queryChars: number;
  queryWords: number;
}

export interface SearchMatches {
  /** Matching entries, best first. */
  entries: SearchIndexEntry[];
  /** The query's stems, for marking the words that matched. */
  stems: string[];
}

export interface SearchTools {
  /** The words of a text, lowercased and without accents, in order. */
  wordsOf(text: string): string[];
  /** A word's simple English stem: "walking", "walked" and "walks" all give "walk". */
  stemWord(word: string): string;
  /** Unique stems of a text, space-separated, for the index. */
  stemsOf(text: string, maxWords: number): string;
  /** Entries holding every word of the query, title matches first, then in index order (newest first). */
  findEntries(index: SearchIndex, query: string, limits: SearchLimitsForTools): SearchMatches;
  /** The text escaped for HTML, with each word whose stem is in `stems` inside <mark>. */
  markWords(text: string, stems: readonly string[]): string;
}

export function searchTools(): SearchTools {
  const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;
  const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const isConsonant = (letter: string) => /[bcdfghjkmnpqrtvwxz]/.test(letter);

  /** Drops one letter of a doubled final consonant left by a suffix: "running" to "run", "stopped" to "stop". */
  function undouble(stem: string): string {
    const last = stem[stem.length - 1] ?? "";
    return stem.length > 2 && last === stem[stem.length - 2] && isConsonant(last) ? stem.slice(0, -1) : stem;
  }

  function stemWord(word: string): string {
    return stemFolded(fold(word));
  }

  function stemFolded(word: string): string {
    const plain = word.replace(/['’]s$/, "");
    // Short words are left alone, so "is", "was" and "news" keep their meaning.
    if (plain.length <= 3) return plain;
    if (plain.endsWith("ies") && plain.length > 4) return `${plain.slice(0, -3)}y`;
    if (plain.endsWith("ing") && plain.length > 5) return undouble(plain.slice(0, -3));
    if (plain.endsWith("ed") && plain.length > 4) return undouble(plain.slice(0, -2));
    if (/(?:ss|sh|ch|x|z)es$/.test(plain)) return plain.slice(0, -2);
    if (plain.endsWith("s") && !plain.endsWith("ss") && !plain.endsWith("us") && !plain.endsWith("is")) return plain.slice(0, -1);
    return plain;
  }

  const wordsOf = (text: string): string[] => fold(text).match(WORD) ?? [];

  function stemsOf(text: string, maxWords: number): string {
    const stems = new Set<string>();
    // Stop scanning at the same word budget even on long articles with
    // repeated words. Never collect the entire token list first.
    const value = fold(text);
    // A word and its separator take at least two code units, except for
    // the last word. On short input a single match avoids one result object
    // per token and cannot exceed the word budget.
    if (value.length <= Math.min(4096, maxWords * 2)) {
      for (const word of value.match(WORD) ?? []) stems.add(stemFolded(word));
      return [...stems].join(" ");
    }
    const words = new RegExp(WORD);
    for (let n = 0; n < maxWords; n++) {
      const match = words.exec(value);
      if (!match) break;
      stems.add(stemFolded(match[0]));
    }
    return [...stems].join(" ");
  }

  // An index is parsed once and held per isolate, so each entry's word set is split once, not per query.
  const wordSets = new WeakMap<SearchIndexEntry, Set<string>>();
  function wordSetOf(entry: SearchIndexEntry): Set<string> {
    const known = wordSets.get(entry);
    if (known) return known;
    const words = new Set(entry.w.split(" "));
    wordSets.set(entry, words);
    return words;
  }

  function findEntries(index: SearchIndex, query: string, limits: SearchLimitsForTools): SearchMatches {
    const stems = [...new Set(wordsOf(query.slice(0, limits.queryChars)).slice(0, limits.queryWords).map(stemWord))];
    if (stems.length === 0) return { entries: [], stems };
    const scored: { entry: SearchIndexEntry; score: number; order: number }[] = [];
    index.entries.forEach((entry, order) => {
      const words = wordSetOf(entry);
      if (!stems.every((stem) => words.has(stem))) return;
      const titleWords = new Set(wordsOf(entry.t).map(stemWord));
      scored.push({ entry, score: stems.filter((stem) => titleWords.has(stem)).length, order });
    });
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return { entries: scored.map((item) => item.entry), stems };
  }

  const escape = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

  function markWords(text: string, stems: readonly string[]): string {
    const wanted = new Set(stems);
    let out = "";
    let from = 0;
    // The pattern runs on the text as written, so accents and capitals stay as the author typed them.
    for (const match of text.matchAll(/[\p{L}\p{N}\u0300-\u036f]+(?:['’][\p{L}]+)?/gu)) {
      out += escape(text.slice(from, match.index));
      out += wanted.has(stemWord(match[0])) ? `<mark>${escape(match[0])}</mark>` : escape(match[0]);
      from = match.index + match[0].length;
    }
    return out + escape(text.slice(from));
  }

  return { wordsOf, stemWord, stemsOf, findEntries, markWords };
}
