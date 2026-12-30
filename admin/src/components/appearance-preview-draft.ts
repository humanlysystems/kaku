// The unsaved Appearance changes a preview frame draws with. The Style tab and the theme preview both
// give them to the server first and then open the page under the address that names them.

import { api } from "../api";
import { router } from "../router";
import { openDraft } from "./appearance-state";
import type { ThemeName } from "./appearance-themes";

/** Where the server draws a site page in a look: a theme, or `<theme>@<draft>.<revision>`; see src/admin/preview.ts, themePreviewTarget. */
export const frameAddress = (look: string, page: string): string => `${router.base}/theme-preview/${look}${page === "/" ? "" : page}`;

/** This tab's draft on the server, so another tab's preview keeps its own. */
const draftId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
let isDraftSent = false;

/**
 * Gives the server the unsaved Appearance changes the preview draws with, or takes back the ones this tab
 * sent, and returns the look to draw. The look names the revision these changes got, so a slower answer to an
 * earlier preview never changes this one. A version that is only checked is no theme the draft can use, so its
 * preview shows what is saved.
 *
 * The server also draws the site in the look it gets, so that saving it takes less time: at once when the theme
 * was `chosen` with Use this theme, else after the person stops at it.
 */
export async function sendUnsavedChanges(theme: ThemeName, { installed = true, chosen = false } = {}): Promise<string> {
  const store = installed ? openDraft.store : null;
  const draft = store?.previewOf(theme);
  if (!draft) {
    if (isDraftSent) await api.delete(`/appearance/preview/${draftId}`);
    isDraftSent = false;
    return theme;
  }
  isDraftSent = true;
  const sent = api.put<{ revision: number }>(`/appearance/preview/${draftId}`, { ...draft, chosen });
  if (!store!.dirty()) {
    // Another theme with nothing changed: its preview needs no draft, so it neither waits for this nor fails with it.
    sent.catch(() => undefined);
    return theme;
  }
  const { revision } = await sent;
  return `${theme}@${draftId}.${revision}`;
}

/** Has the theme the draft now has drawn by the time it is saved. The save works without it, so a failure stays quiet. */
export const drawAhead = (theme: ThemeName, chosen: boolean): void => void sendUnsavedChanges(theme, { chosen }).catch(() => undefined);
