import { describe, expect, it } from "vitest";
import { videoLink } from "../src/lib/video-links";
import { bodyFromText } from "../src/content/body";
import { renderBody } from "../src/render/body";

const ID = "aB3_-aaaaaa";
const YOUTUBE = `https://www.youtube-nocookie.com/embed/${ID}`;
const VIMEO = "https://player.vimeo.com/video/123456";

describe("video links", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}&t=10s`, YOUTUBE],
    [`https://m.youtube.com/watch?v=${ID}`, YOUTUBE],
    [`https://youtu.be/${ID}?si=abc_1`, YOUTUBE],
    [`https://www.youtube.com/shorts/${ID}?feature=share`, YOUTUBE],
    [`https://m.youtube.com/shorts/${ID}`, YOUTUBE],
    [YOUTUBE, YOUTUBE],
    ["https://vimeo.com/123456?share=copy#t=0", `${VIMEO}?dnt=1`],
    ["https://vimeo.com/123456/8272103f6e?share=copy", `${VIMEO}?h=8272103f6e&dnt=1`],
    [VIMEO, `${VIMEO}?dnt=1`],
    [`${VIMEO}?badge=0&h=8272103f6e&app_id=1`, `${VIMEO}?h=8272103f6e&dnt=1`],
  ])("embeds %s on the site", (address, player) => {
    expect(videoLink(address)?.player).toBe(player);
    expect(String(renderBody(bodyFromText(`Before.\n\n${address}\n\nAfter.`), () => null).html)).toContain(`<iframe src="${player.replaceAll("&", "&amp;")}"`);
  });

  it.each([
    `http://youtu.be/${ID}`,
    `https://youtube.com.evil.example/shorts/${ID}`,
    `https://www.youtube.com/shorts/${ID}/more`,
    `https://youtu.be/${ID}?t=1 is worth a watch`,
    "https://vimeo.com/channels/staffpicks",
    "https://vimeo.com/123456/abc/def",
    "https://player.vimeo.com/video/12\"onload=1",
  ])("leaves %s as text", (address) => {
    expect(videoLink(address)).toBeNull();
    expect(String(renderBody(bodyFromText(address), () => null).html)).not.toContain("<iframe");
  });
});
