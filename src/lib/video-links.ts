// Which addresses are embedded videos, and what each one's player is. The editor and the site's
// renderer both ask here, so a video that shows as an embed while writing is one on the site too.
// No imports, because the Worker and the admin both read it.

/** Where embedded videos are framed from. The privacy policy looks for these addresses in published bodies. */
export const YOUTUBE_PLAYER = "https://www.youtube-nocookie.com/embed/";
export const VIMEO_PLAYER = "https://player.vimeo.com/video/";

export interface VideoLink {
  provider: "youtube" | "vimeo";
  /** The player's address, built only from the video's id and, for an unlisted Vimeo video, its hash. */
  player: string;
}

// The part after the id may hold anything but spaces: a line that goes on in words is a sentence.
const YOUTUBE = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/|(?:www\.)?youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{11})(?:[&?#]\S*)?$/;
const VIMEO = /^https:\/\/(?:(?:www\.)?vimeo\.com\/(\d{1,12})(?:\/([A-Za-z0-9]{1,20}))?|player\.vimeo\.com\/video\/(\d{1,12}))(\?[^\s#]*)?(?:#\S*)?$/;
/** An unlisted Vimeo video plays only with its hash, which player addresses carry as `h`. */
const VIMEO_HASH = /[?&]h=([A-Za-z0-9]{1,20})(?:&|$)/;

/** The video an address belongs to, or null when it is not a YouTube or Vimeo video. */
export function videoLink(address: string): VideoLink | null {
  const url = address.trim();
  const youtube = YOUTUBE.exec(url);
  if (youtube) return { provider: "youtube", player: `${YOUTUBE_PLAYER}${youtube[1]}` };
  const vimeo = VIMEO.exec(url);
  if (!vimeo) return null;
  const [, pageId, pageHash, playerId, query = ""] = vimeo;
  const hash = pageHash ?? VIMEO_HASH.exec(query)?.[1];
  return { provider: "vimeo", player: `${VIMEO_PLAYER}${pageId ?? playerId}?${hash ? `h=${hash}&` : ""}dnt=1` };
}
