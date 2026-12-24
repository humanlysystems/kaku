// Substack's export (Settings › Exports): a zip with posts.csv, one row per post with post_id,
// post_date, is_published, type, title and subtitle, and one HTML file per post under posts/, named
// <post_id>.html, where the post id is a number, a dot and the post's slug. Posts lived at
// /p/<slug> on the publication. Podcast episodes and threads are listed as skipped.

import { type ImportedItem, type ParsedExport, type SkippedGroup, isoDate, PACKED_PREFIX } from "../model";
import { type PackedFiles, packedPictures, textFile } from "./packed";

export class SubstackError extends Error {}

/** Rows of a CSV file with a header line: quoted fields, doubled quotes and line breaks inside quotes. */
export function parseCsv(source: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index++;
      } else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"') quoted = true;
    else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && source[index + 1] === "\n") index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += character;
  }
  if (field || row.length > 0) rows.push([...row, field]);
  const [header = [], ...body] = rows.filter((line) => line.some((cell) => cell !== ""));
  return body.map((line) => Object.fromEntries(header.map((name, column) => [name.trim(), line[column] ?? ""])));
}

const IMPORTED_TYPES = new Set(["newsletter", ""]);

export function parseSubstack(files: PackedFiles): Omit<ParsedExport, "source"> {
  const csvPath = [...files.keys()].find((path) => /(^|\/)posts\.csv$/.test(path));
  if (!csvPath) throw new SubstackError("This zip has no posts.csv. Choose the zip from Exports in your Substack settings.");
  const folder = csvPath.slice(0, csvPath.lastIndexOf("/") + 1);
  const now = new Date().toISOString();
  const items: ImportedItem[] = [];
  const skipped = new Map<string, SkippedGroup>();
  for (const row of parseCsv(textFile(files, csvPath) ?? "")) {
    const id = row.post_id ?? "";
    const type = (row.type ?? "").trim();
    const published = row.is_published === "true";
    const date = isoDate(row.post_date ?? "", now);
    if (!IMPORTED_TYPES.has(type)) {
      if (published) {
        const group = skipped.get(type) ?? { type, titles: [] };
        group.titles.push({ title: row.title ?? "", date });
        skipped.set(type, group);
      }
      continue;
    }
    const slug = id.slice(id.indexOf(".") + 1);
    const htmlPath = `${folder}posts/${id}.html`;
    items.push({
      key: id,
      kind: "post",
      title: row.title ?? "",
      html: textFile(files, htmlPath) ?? "",
      excerpt: row.subtitle ?? "",
      slug,
      status: published ? "published" : "draft",
      date,
      oldPaths: published && slug ? [`/p/${slug}`] : [],
      categories: [],
      tags: [],
      authorKey: null,
      comments: [],
      baseUrl: `${PACKED_PREFIX}${htmlPath}`,
    });
  }
  return { oldOrigin: null, items, authors: [], categories: [], skipped: [...skipped.values()], imageBytes: {}, packedImages: packedPictures(files) };
}
