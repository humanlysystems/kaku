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
 */
export async function sendUnsavedChanges(theme: ThemeName, installed = true): Promise<string> {
  const draft = installed ? openDraft.store?.previewOf(theme) : null;
  if (!draft) {
    if (isDraftSent) await api.delete(`/appearance/preview/${draftId}`);
    isDraftSent = false;
    return theme;
  }
  isDraftSent = true;
  // The server also starts drawing the site in this look, so that saving it takes less time.
  const { revision } = await api.put<{ revision: number }>(`/appearance/preview/${draftId}`, draft);
  return `${theme}@${draftId}.${revision}`;
}
