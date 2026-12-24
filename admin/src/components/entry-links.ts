// Where the admin edits each kind of entry, and the words a link to one shows: the dashboard's failed
// update and Media's "Used in" list link to entries of any kind.

export type LinkedEntryType = "post" | "page" | "project" | "note";

const EDITOR_PATH = { post: "/posts", page: "/pages", project: "/projects" } as const;

/** A note opens in the Notes screen's box, which reads ?edit= (screens/notes.ts); the others have an editor of their own. */
export const entryEditPath = (type: LinkedEntryType, id: string): string => (type === "note" ? `/notes?edit=${id}` : `${EDITOR_PATH[type]}/${id}`);

/** A note has no title, so the server sends its text in the title's place; an empty one reads as in the Notes list. */
export const entryLinkText = (type: LinkedEntryType, title: string | null): string => title || (type === "note" ? "Empty note" : "Untitled");
