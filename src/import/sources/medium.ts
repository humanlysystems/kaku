// Medium's export (Settings › Security and apps › Download your information): a zip with one HTML
// file per story under posts/, named like 2024-03-18_Notes-on-slow-mornings-1a2b3c4d5e6f.html, and
// drafts named draft_<title>-<id>.html. Each file holds the title (h1.p-name), the text
// (section.e-content), the publish time (time.dt-published) and the story's address (a.p-canonical).
// Responses are stories too in this export; Kaku imports each as a post. Images stay on Medium's
// own image server and are copied from there.

import { type ImportedItem, type ParsedExport, isoDate, originOf, pathOf } from "../model";
import { findElement, hasClass, htmlText, parseHtml, serialiseHtml, type HtmlElement, type HtmlNode } from "../html";
import { type PackedFiles, packedPictures, textFile } from "./packed";

export class MediumError extends Error {}



function story(path: string, source: string, now: string): ImportedItem {
  const nodes = parseHtml(source);
  const titleElement = findElement(nodes, (element) => hasClass(element, "p-name"));
  const content = findElement(nodes, (element) => hasClass(element, "e-content"));
  const published = findElement(nodes, (element) => hasClass(element, "dt-published"));
  const canonical = findElement(nodes, (element) => hasClass(element, "p-canonical"))?.attributes.href ?? "";
  const file = path.split("/").pop()!;
  const draft = file.startsWith("draft_");
  // The title repeats as the body's first heading; it is the entry's title, not part of its text.
  const body = content ? content.children : [];
  const firstHeading = findElement(body, (element) => /^h[1-4]$/.test(element.tag));
  const title = (titleElement ? htmlText(titleElement) : "").trim();
  const withoutTitle = firstHeading && htmlText(firstHeading).trim() === title ? removeNode(body, firstHeading) : body;
  const storyPath = canonical ? pathOf(canonical) : null;
  const slug = (storyPath ?? "").split("/").pop()?.replace(/-[0-9a-f]{8,16}$/, "") ?? "";
  return {
    key: file,
    kind: "post",
    title,
    html: serialiseHtml(withoutTitle),
    excerpt: "",
    slug,
    status: draft ? "draft" : "published",
    date: isoDate(published?.attributes.datetime ?? file.slice(0, 10), now),
    oldPaths: storyPath && !draft ? [storyPath] : [],
    categories: [],
    tags: [],
    authorKey: null,
    comments: [],
    baseUrl: canonical || null,
  };
}

/** The nodes with one element taken out, wherever it sits. */
function removeNode(nodes: readonly HtmlNode[], target: HtmlElement): HtmlNode[] {
  return nodes.flatMap((node): HtmlNode[] => (node === target ? [] : typeof node === "string" ? [node] : [{ ...node, children: removeNode(node.children, target) }]));
}

export function parseMedium(files: PackedFiles): Omit<ParsedExport, "source"> {
  const now = new Date().toISOString();
  const paths = [...files.keys()].filter((path) => /(^|\/)posts\/[^/]+\.html$/i.test(path)).sort();
  if (paths.length === 0) throw new MediumError("This zip has no Medium stories in it. Choose the zip from Download your information, with its posts folder inside.");
  const items = paths.map((path) => story(path, textFile(files, path) ?? "", now));
  return { oldOrigin: originOf(items.find((item) => item.baseUrl)?.baseUrl ?? ""), items, authors: [], categories: [], skipped: [], imageBytes: {}, packedImages: packedPictures(files) };
}
