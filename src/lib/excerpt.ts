// The excerpt an entry falls back to when its author wrote none: its text as one plain line, cut at
// a word. Search results and a note's link previews both use it, so they read the same.

/** Collapses whitespace and cuts at the last word that fits in `maxChars`, adding an ellipsis when it cuts. */
export function plainExcerpt(text: string, maxChars: number): string {
  const source = text.replace(/\s+/g, " ").trim();
  if (source.length <= maxChars) return source;
  const cut = source.slice(0, maxChars);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))}…`;
}
