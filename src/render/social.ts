// Settings keep each social profile as a bare handle; this builds the profile address from a fixed
// table per network, so a theme or structured data never links to an address the owner typed freely.

import type { SocialNetwork } from "../db/settings";
import { safeUrl } from "../lib/html";

const PROFILES: Record<SocialNetwork, { label: string; url: (handle: string) => string | null }> = {
  github: { label: "GitHub", url: (handle) => `https://github.com/${encodeURIComponent(handle)}` },
  mastodon: { label: "Mastodon", url: mastodonUrl },
  linkedin: { label: "LinkedIn", url: (handle) => `https://www.linkedin.com/in/${encodeURIComponent(handle)}` },
  instagram: { label: "Instagram", url: (handle) => `https://www.instagram.com/${encodeURIComponent(handle)}` },
  facebook: { label: "Facebook", url: (handle) => `https://www.facebook.com/${encodeURIComponent(handle)}` },
  x: { label: "X", url: (handle) => `https://x.com/${encodeURIComponent(handle)}` },
  bluesky: { label: "Bluesky", url: (handle) => `https://bsky.app/profile/${encodeURIComponent(handle)}` },
  threads: { label: "Threads", url: (handle) => `https://www.threads.net/@${encodeURIComponent(handle)}` },
  tumblr: { label: "Tumblr", url: (handle) => `https://${encodeURIComponent(handle)}.tumblr.com` },
  youtube: { label: "YouTube", url: (handle) => `https://www.youtube.com/@${encodeURIComponent(handle)}` },
};

/** "@name@server" becomes https://server/@name; anything else is not a Mastodon handle. */
function mastodonUrl(handle: string): string | null {
  const match = /^@?([^@\s/]+)@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(handle);
  return match ? `https://${match[2]}/@${encodeURIComponent(match[1] ?? "")}` : null;
}

export const socialLabel = (network: SocialNetwork): string => PROFILES[network].label;

/** The profile address for a handle, or null when the handle does not fit the network. */
export function socialUrl(network: SocialNetwork, handle: string): string | null {
  const profile = PROFILES[network];
  if (!profile) return null;
  const trimmed = handle.trim();
  // Values saved before handles were enforced may already be full addresses.
  return safeUrl(/^https?:\/\//i.test(trimmed) ? trimmed : (profile.url(trimmed) ?? ""));
}
