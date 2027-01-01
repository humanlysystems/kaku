// The excerpt an entry falls back to when its author wrote none: its text as one plain line, cut at
// a word. Search results and a note's link previews both use it, so they read the same.

/** Collapses whitespace and cuts at the last word that fits in `maxChars`, adding an ellipsis when it cuts. */
export function plainExcerpt(text: string, maxChars: number): string {
  // Only a prefix is needed. Even a long run of leading whitespace or
  // an unbroken URL must not require a second full article in memory.
  // A short, single-spaced paragraph already has the right whitespace.
  if (text.length <= 4096 && !/^\s|\s$|[^\S ]|  /.test(text)) {
    if (text.length <= maxChars) return text;
    const prefix = text.slice(0, maxChars);
    return prefix.slice(0, Math.max(prefix.lastIndexOf(" "), 1)) + "…";
  }
  let source = "";
  const words = /\S+/g;
  while (source.length <= maxChars) {
    const match = words.exec(text);
    if (!match) break;
    if (source) source += " ";
    source += match[0].slice(0, maxChars + 1 - source.length);
  }
  if (source.length <= maxChars) return source;
  const cut = source.slice(0, maxChars);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
}
