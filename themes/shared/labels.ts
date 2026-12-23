// Wording that themes share.

/**
 * A section's name inside a sentence, as in "All writing": "Writing" becomes "writing" and "Field
 * Notes" becomes "field notes". A word with a capital past its first letter, such as "AI", stays.
 */
export const nameInSentence = (name: string): string =>
  name.replace(/\p{L}+/gu, (word) => (word.slice(1) === word.slice(1).toLowerCase() ? word.toLowerCase() : word));
