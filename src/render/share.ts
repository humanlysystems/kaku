// Share buttons as plain links, built here at publish time from a fixed table per button, so a theme
// never loads a social site's script and a reader is tracked by nobody until they click.

import { DEFAULT_SETTINGS, type ShareButton, type SharingSettings } from "../db/settings";
import type { PublishedEntry, ShareData, ShareLink } from "./types";

/** What a share address is built from: the entry's full address, its title and its cover's full address. */
interface ShareTarget {
  url: string;
  title: string;
  image: string | null;
}

const encode = encodeURIComponent;

const SHARE_TABLE: Record<ShareButton, { label: string; url: (target: ShareTarget) => string }> = {
  copy: { label: "Copy link", url: (target) => target.url },
  facebook: { label: "Facebook", url: (target) => `https://www.facebook.com/sharer/sharer.php?u=${encode(target.url)}` },
  x: { label: "X", url: (target) => `https://x.com/intent/tweet?url=${encode(target.url)}&text=${encode(target.title)}` },
  linkedin: { label: "LinkedIn", url: (target) => `https://www.linkedin.com/sharing/share-offsite/?url=${encode(target.url)}` },
  bluesky: { label: "Bluesky", url: (target) => `https://bsky.app/intent/compose?text=${encode(`${target.title} ${target.url}`)}` },
  threads: { label: "Threads", url: (target) => `https://www.threads.net/intent/post?text=${encode(`${target.title} ${target.url}`)}` },
  pinterest: { label: "Pinterest", url: (target) => `https://www.pinterest.com/pin/create/button/?url=${encode(target.url)}&description=${encode(target.title)}${target.image ? `&media=${encode(target.image)}` : ""}` },
  reddit: { label: "Reddit", url: (target) => `https://www.reddit.com/submit?url=${encode(target.url)}&title=${encode(target.title)}` },
  email: { label: "Email", url: (target) => `mailto:?subject=${encode(target.title)}&body=${encode(target.url)}` },
  native: { label: "Share…", url: (target) => target.url },
};

/** Whether the entry's kind and list take share buttons under the site's settings and its own switch. */
function showsButtons(settings: SharingSettings, entry: PublishedEntry, listPath: string | null): boolean {
  if (!settings.enabled || entry.fields.share === false) return false;
  if (entry.type === "page") return settings.pages;
  return listPath !== null && !settings.hiddenSections.includes(listPath);
}

/**
 * The share block for one entry page. `listPath` is the section the entry is listed in. Settings saved
 * before sharing existed have no sharing group, so they read the default, which is off.
 */
export function shareData(stored: SharingSettings | undefined, entry: PublishedEntry, listPath: string | null, origin: string): ShareData {
  const settings = stored ?? DEFAULT_SETTINGS.reading.sharing;
  if (!showsButtons(settings, entry, listPath)) return { enabled: false, placement: settings.placement, links: [] };
  const target: ShareTarget = { url: `${origin}${entry.path}`, title: entry.previewTitle || entry.title, image: entry.cover ? `${origin}${entry.cover.url}` : null };
  const links: ShareLink[] = settings.buttons.map((button) => ({ button, label: SHARE_TABLE[button].label, url: SHARE_TABLE[button].url(target) }));
  return { enabled: true, placement: settings.placement, links };
}
