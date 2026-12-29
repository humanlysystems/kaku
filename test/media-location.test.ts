// A photo on the site does not say where it was taken, and the file as uploaded stays available to the people who may
// change it (src/media/location.ts).

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { DAY_MS } from "../src/config";
import { crc32 } from "../src/lib/crc32";
import { purgeExpiredTrash, removeOrphanFiles } from "../src/media/cleanup";
import { withoutLocation } from "../src/media/location";
import { sniffMedia } from "../src/media/sniff";
import { photo, stored } from "./body";
import { call, publishEntry, settleSite, signedInAs } from "./helpers";
import { PLACED_AVIF, PLACED_JPEG, PLACED_PNG } from "./photo-fixtures";

const latin1 = new TextDecoder("latin1");
const encoded = (text: string): Uint8Array => Uint8Array.from(text, (character) => character.charCodeAt(0));
const joined = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(parts.flatMap((part) => [...part]));
const REAL = { jpeg: PLACED_JPEG, png: PLACED_PNG, avif: PLACED_AVIF };

/** Which bytes differ, as one stretch from the first to the last. */
function changedStretch(before: Uint8Array, after: Uint8Array): Uint8Array {
  const changed = [...before.keys()].filter((index) => before[index] !== after[index]);
  return after.subarray(changed[0], changed.at(-1)! + 1);
}

/** Every chunk of a PNG with whether its checksum is right. */
function chunks(png: Uint8Array): { type: string; text: string; sound: boolean }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const found = [];
  for (let at = 8; at + 12 <= png.length; at += 12 + view.getUint32(at)) {
    const end = at + 8 + view.getUint32(at);
    found.push({ type: latin1.decode(png.subarray(at + 4, at + 8)), text: latin1.decode(png.subarray(at + 8, end)), sound: view.getUint32(end) === crc32(png.subarray(at + 4, end)) });
  }
  return found;
}

function chunk(type: string, content: string): Uint8Array {
  const body = encoded(type + content);
  const framed = new Uint8Array(body.length + 8);
  const view = new DataView(framed.buffer);
  view.setUint32(0, content.length);
  framed.set(body, 4);
  view.setUint32(body.length + 4, crc32(body));
  return framed;
}

describe("taking the place out of a photo", () => {
  it.each(["jpeg", "png", "avif"] as const)("empties the GPS list of a real %s and nothing else", (kind) => {
    const before = REAL[kind];
    const after = withoutLocation(before)!;
    expect(after).not.toBeNull();
    expect(after.length).toBe(before.length);
    // Apart from a PNG's checksum, everything that changed is one stretch of zeroes.
    const stretch = kind === "png" ? chunks(after).find(({ type }) => type === "eXIf")!.text : latin1.decode(changedStretch(before, after));
    expect(stretch).toMatch(kind === "png" ? /\0{60}/ : /^\0{60,}$/);
    expect(latin1.decode(after)).toContain("Lens 1");
    expect(sniffMedia(after)).toEqual(sniffMedia(before));
    expect(withoutLocation(after)).toBeNull();
  });

  it("keeps every checksum of a PNG right", () => {
    expect(chunks(withoutLocation(PLACED_PNG)!).every(({ sound }) => sound)).toBe(true);
  });

  it("blanks the place in XMP, as an attribute and as an element, and keeps the rest", () => {
    const xmp = `<rdf:Description exif:GPSLatitude="27,35.5N" exif:GPSLongitude='86,33.8E' tiff:Make="Acme"><exif:GPSAltitude>8850/1</exif:GPSAltitude><dc:title>GPS "N"</dc:title></rdf:Description>`;
    const after = latin1.decode(withoutLocation(encoded(xmp))!);
    expect(after).toBe(xmp.replace("27,35.5N", " ".repeat(8)).replace("86,33.8E", " ".repeat(8)).replace("8850/1", " ".repeat(6)));
  });

  it("reaches the picture and the short video that a phone appends to a photo", () => {
    const video = encoded("ftypmp42 \u00a9xyz\0\u0016\u0015\u00c7+27.5916+086.5640/ moov");
    const after = withoutLocation(joined(PLACED_JPEG, PLACED_JPEG, video))!;
    const cleanOne = withoutLocation(PLACED_JPEG)!;
    expect(after).toEqual(joined(cleanOne, cleanOne, encoded(`ftypmp42 \u00a9xyz\0\u0016\u0015\u00c7${" ".repeat(17)}/ moov`)));
  });

  it("empties details that a PNG holds packed, as they cannot be searched", () => {
    const start = PLACED_PNG.subarray(0, 33);
    const packed = joined(start, chunk("zTXt", "Raw profile type exif\0\0packed"), chunk("tEXt", "Title\0Everest"), chunk("IEND", ""));
    const after = chunks(withoutLocation(packed)!);
    expect(after.map(({ type, text }) => [type, text]).slice(1)).toEqual([["tEXt", `Raw profile type exif\0${" ".repeat(7)}`], ["tEXt", "Title\0Everest"], ["IEND", ""]]);
    expect(after.every(({ sound }) => sound)).toBe(true);
  });

  it("leaves a file that says no place, or is cut short, as it is", () => {
    expect(withoutLocation(encoded("GPS exif:GPS II*\0 MM\0* \u00a9xyz +1"))).toBeNull();
    for (let length = 0; length < PLACED_JPEG.length; length += 7) expect(() => withoutLocation(PLACED_JPEG.subarray(0, length))).not.toThrow();
  });
});

describe("an uploaded photo", () => {
  let owner = "";
  let author = "";
  beforeAll(async () => {
    owner = await signedInAs("placed-owner@site.example", "owner");
    author = await signedInAs("placed-author@site.example", "author");
  });

  interface Uploaded {
    id: string;
    url: string;
    width: number;
    height: number;
    has_original: number;
  }
  const upload = async (raw: Uint8Array): Promise<Uploaded> => ((await (await call("/ctrl/api/media?filename=Mountain%20top.jpg&place=library", { raw, cookie: owner })).json()) as { media: Uploaded }).media;
  const bytesAt = async (path: string, cookie?: string) => new Uint8Array(await (await call(path, cookie ? { cookie } : {})).arrayBuffer());

  it("is public without its place, and whole for those who may change it", async () => {
    const media = await upload(PLACED_JPEG);
    expect(media).toMatchObject({ width: 16, height: 24, has_original: 1 });
    expect(await bytesAt(media.url)).toEqual(withoutLocation(PLACED_JPEG));
    const original = `/ctrl/api/media/${media.id}/original`;
    expect(await bytesAt(original, owner)).toEqual(PLACED_JPEG);
    expect((await call(original, { cookie: owner })).headers.get("Content-Disposition")).toBe('attachment; filename="mountain-top.jpg"');
    expect((await call(original, { cookie: author })).status).toBe(403);
    expect((await call(original)).status).toBe(401);
    // Its address follows from the public one, so it must not answer.
    expect((await call(`${media.url}.original`)).status).toBe(404);
  });

  it("is stored once when it says no place", async () => {
    const plain = withoutLocation(PLACED_PNG)!;
    const media = await upload(plain);
    expect(media.has_original).toBe(0);
    expect(await env.MEDIA.head(`${media.url.slice(1)}.original`)).toBeNull();
    expect(await bytesAt(`/ctrl/api/media/${media.id}/original`, owner)).toEqual(plain);
  });

  it("keeps the uploaded file through the clean-up, and loses both files with the trash", async () => {
    const media = await upload(PLACED_JPEG);
    const key = media.url.slice(1);
    await removeOrphanFiles(env, Date.now() + 2 * DAY_MS);
    expect(await env.MEDIA.head(`${key}.original`)).not.toBeNull();
    await env.DB.prepare("UPDATE media SET trashed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(media.id).run();
    await purgeExpiredTrash(env);
    expect([await env.MEDIA.head(key), await env.MEDIA.head(`${key}.original`)]).toEqual([null, null]);
  });
});

describe("checking older pictures", () => {
  const check = async (cookie: string) => (await (await call("/ctrl/api/media/check", { body: {}, cookie })).json()) as Record<string, number>;
  const left = async (cookie: string) => ((await (await call("/ctrl/api/media/check", { cookie })).json()) as { left: number }).left;

  /** A photo as an earlier Kaku stored it: whole, and with the size it has lying on its side. */
  async function olderPhoto(id: string, bytes: Uint8Array | null): Promise<string> {
    const key = `media/library/2026-01/${id}.jpg`;
    if (bytes) await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/jpeg" } });
    await env.DB.prepare("INSERT INTO media (id, r2_key, folder, filename, mime, bytes, width, height, sha256, uploaded_by, uploaded_at) VALUES (?, ?, 'library/2026-01', 'old.jpg', 'image/jpeg', 1, 24, 16, '', 'u', '2026-01-01T00:00:00.000Z')").bind(id, key).run();
    return key;
  }
  const row = (id: string) => env.DB.prepare("SELECT width, height, has_original, checked FROM media WHERE id = ?").bind(id).first();

  it("puts sizes right and removes places at the same address, a few files at a time", async () => {
    const owner = await signedInAs("check-owner@site.example", "owner");
    const editor = await signedInAs("check-editor@site.example", "editor");
    const author = await signedInAs("check-author@site.example", "author");
    await env.DB.prepare("UPDATE media SET checked = 1").run();
    const keys = await Promise.all(["a", "b", "c", "d", "e", "f"].map((name) => olderPhoto(`older-${name}`, PLACED_JPEG)));
    await olderPhoto("older-g", null);
    expect((await call("/ctrl/api/media/check", { body: {}, cookie: author })).status).toBe(403);
    expect(await left(editor)).toBe(7);
    expect(await check(owner)).toEqual({ sizesFixed: 5, placesRemoved: 5, unreadable: 0, left: 2 });
    // Another person goes on where this one stopped.
    expect(await check(editor)).toEqual({ sizesFixed: 1, placesRemoved: 1, unreadable: 1, left: 0 });
    expect(await check(owner)).toEqual({ sizesFixed: 0, placesRemoved: 0, unreadable: 0, left: 0 });

    expect(await row("older-f")).toEqual({ width: 16, height: 24, has_original: 1, checked: 1 });
    expect(await row("older-g")).toEqual({ width: 24, height: 16, has_original: 0, checked: 1 });
    expect(new Uint8Array(await (await env.MEDIA.get(keys[0]!))!.arrayBuffer())).toEqual(withoutLocation(PLACED_JPEG));
    expect(new Uint8Array(await (await env.MEDIA.get(`${keys[0]}.original`))!.arrayBuffer())).toEqual(PLACED_JPEG);
    // One waiting build brings all the new sizes to the site.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM publish_jobs WHERE idempotency_key LIKE 'media-size:older-%'").first("n")).toBeLessThanOrEqual(2);
  });

  it("goes on after a check that was cut off between the file and its row", async () => {
    const owner = await signedInAs("check-again@site.example", "owner");
    const key = await olderPhoto("older-cut", withoutLocation(PLACED_JPEG));
    await env.MEDIA.put(`${key}.original`, PLACED_JPEG);
    expect(await check(owner)).toMatchObject({ sizesFixed: 1, placesRemoved: 0, left: 0 });
    expect(await row("older-cut")).toEqual({ width: 16, height: 24, has_original: 1, checked: 1 });
    expect(new Uint8Array(await (await env.MEDIA.get(`${key}.original`))!.arrayBuffer())).toEqual(PLACED_JPEG);
  });

  it("brings the new size to a published page, whose address and picture stay the same", async () => {
    const owner = await signedInAs("check-page@site.example", "owner");
    const key = await olderPhoto("older-page", PLACED_JPEG);
    await publishEntry(owner, "post", "summit", { body_json: stored(photo(`/${key}`, "The top")) });
    await settleSite();
    const page = async () => (await call("/summit")).text();
    expect(await page()).toContain('width="24" height="16"');
    await check(owner);
    await settleSite();
    const after = await page();
    expect(after).toContain('width="16" height="24"');
    expect(after).toContain(`src="/${key}"`);
  });
});
