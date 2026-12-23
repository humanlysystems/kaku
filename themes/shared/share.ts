// The share buttons Kaku draws for {{> kaku/share}}, as in docs/design/themes/MinimalPostShare*.dc.html.
// Each network is a plain link built on the server (src/render/share.ts), so no social site's script
// loads. Copy link and Share… need a script: they start hidden, and Kaku's share script
// (src/lib/share-script.ts) shows each one only where the browser can do it, so a page without
// scripts shows the plain links alone. Class names: share, share-label, share-list, share-item,
// share-item-network, share-item-copy, share-item-native, share-button, share-<button> and
// share-status.

import { html, raw, type SafeHtml } from "../../src/lib/html";
import type { ShareData, ShareLink } from "../../src/render/types";

const LINK_ICON = raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></svg>');
const MAIL_ICON = raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>');
const SHARE_ICON = raw('<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>');

/** Copy link and Share… work only with Kaku's share script, so a page drawing either needs it. */
export const needsShareScript = (share: ShareData): boolean => share.links.some((link) => link.button === "copy" || link.button === "native");

function shareItem(link: ShareLink): SafeHtml {
  if (link.button === "copy") return html`<li class="share-item share-item-copy" hidden><button class="share-button share-copy" type="button" data-share-copy="${link.url}">${LINK_ICON}${link.label}</button></li>`;
  if (link.button === "native") return html`<li class="share-item share-item-native" hidden><button class="share-button share-native" type="button" data-share-native="${link.url}">${SHARE_ICON}${link.label}</button></li>`;
  const icon = link.button === "email" ? MAIL_ICON : "";
  return html`<li class="share-item share-item-network"><a class="share-button share-${link.button}" href="${link.url}" aria-label="Share on ${link.label}" rel="noopener noreferrer">${icon}${link.label}</a></li>`;
}

/**
 * The buttons with their "Share with" label. `number` tells two copies on one page apart (under the
 * title and below the post), since the list is named by its label's id.
 */
export function shareButtons(share: ShareData, number: number): SafeHtml {
  if (!share.enabled || share.links.length === 0) return html``;
  const labelId = `share-label-${number}`;
  return html`<div class="share" data-share><span class="share-label" id="${labelId}">Share with</span><ul class="share-list" aria-labelledby="${labelId}">${share.links.map(shareItem)}</ul><p class="share-status" role="status"></p></div>`;
}
