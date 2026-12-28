// Text matching in SQL without LIKE: D1 refuses a LIKE pattern over 50 bytes, which a pasted title or about 16
// letters of Hindi or Japanese already pass. instr() takes the text as it is, so nothing needs escaping either.

/** Whether the column holds the bound text, whatever the case of A to Z. */
export const containsSql = (column: string, binding = "?"): string => `instr(lower(${column}), lower(${binding})) > 0`;

/** Whether the column starts with the bound text. */
export const startsWithSql = (column: string, binding = "?"): string => `instr(${column}, ${binding}) = 1`;
