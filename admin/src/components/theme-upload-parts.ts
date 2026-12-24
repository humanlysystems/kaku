// Pieces the upload screen (ThemeUploadCheckFailed and ThemeUploadCheckPassed mockups) and the uploaded
// theme's page (ThemeUploadedDetail mockup) share: the frame with "← Themes", the zip row, the check
// result, the check list, the problems table, the warnings and the facts read from theme.json.

import { type Child, h, s as svg } from "../dom";
import { href } from "../router";
import { MODE_LABEL } from "./appearance-themes";
import { group } from "./settings-rows";
import { pageHead } from "./ui";
import { categoryLabel, sizeText, STARTER_THEME_ADDRESS, themeShot, type UploadedVersion } from "./uploaded-themes";

/** The check as POST /appearance/themes/check answers it (ThemeCheck in src/theme-upload/check.ts). */
export interface ThemeCheck {
  passed: boolean;
  zipBytes: number;
  fileCount: number;
  unpackedBytes: number;
  rows: { key: string; label: string; detail: string; state: "passed" | "failed" | "skipped" }[];
  problems: { file: string | null; line: number | null; reason: string }[];
  warnings: { file: string; text: string }[];
  /** theme.json as read, kept when the check failed too; null when it could not be read. */
  manifest: (UploadedVersion["manifest"]) | null;
  scripts: { path: string; bytes: number }[];
}

export interface CheckResponse {
  check: ThemeCheck;
  /** The zip's file name as it was uploaded. */
  zipName: string;
  version: UploadedVersion | null;
  newVersionOf: { id: string; name: string; version: string } | null;
}

/** "← Themes", then the page head with Appearance above the title. */
export const themeFrame = (title: string, actions: Child[], main: Child[]): HTMLElement =>
  h("div", { class: "tu-stack" }, h("a", { class: "int-back", href: href("/appearance") }, "← Themes"), pageHead(title, { kicker: "Appearance", actions }), main);

const MARK: Record<ThemeCheck["rows"][number]["state"], { path: string; colour: string; text: string }> = {
  passed: { path: "m5 12.5 4.5 4.5L19 7.5", colour: "tu-mark-ok", text: "Passed" },
  failed: { path: "M6.5 6.5l11 11M17.5 6.5l-11 11", colour: "tu-mark-failed", text: "Failed" },
  skipped: { path: "M6 12h12", colour: "tu-mark-skipped", text: "Not run" },
};

const mark = (state: keyof typeof MARK): SVGElement =>
  svg("svg", { class: `tu-mark ${MARK[state].colour}`, width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, svg("path", { d: MARK[state].path }));

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

const zipIcon = (): HTMLElement =>
  h("span", { class: "tu-zip-icon", "aria-hidden": "true" }, svg("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.7 }, svg("path", { d: "M6 3h8l4 4v14H6zM14 3v4h4M11 6h1M11 9h1M11 12h1M10.5 15h2v3h-2z" })));

/** The chosen zip with its icon, size and file count, and the button that picks another. */
export function zipRow(zipName: string, check: ThemeCheck | null, choose: HTMLButtonElement): HTMLElement {
  const hint = check ? `${sizeText(check.zipBytes)}, ${plural(check.fileCount, "file")}, checked just now` : "A zip of the theme’s folder";
  return h("div", { class: "set-row" }, h("span", { class: "tu-zip" }, zipIcon(), h("span", { class: "set-label" }, h("span", { class: "tu-zip-name" }, check ? zipName : "No zip chosen"), h("span", { class: "set-hint" }, hint))), choose);
}

/**
 * The check's outcome. A pass is announced politely (role status) and a failure at once (role alert),
 * as the mockups mark them; the inset bar and the mark carry the same state for sighted owners.
 */
export function checkStatus(passed: boolean, title: string, text: string): HTMLElement {
  return h("div", { class: ["tu-status", passed ? "tu-status-ok" : "tu-status-failed"], role: passed ? "status" : "alert" }, mark(passed ? "passed" : "failed"), h("span", { class: "tu-status-text" }, h("strong", {}, title), h("span", {}, text)));
}

/** What Kaku checks, one row per check with its result (the mockups' right-hand column). */
export function checkList(check: ThemeCheck, extensions: readonly string[]): HTMLElement {
  const rows = check.rows.map((row) =>
    h("li", { class: "set-row tu-check" }, h("span", { class: "tu-check-text" }, mark(row.state), h("span", { class: "set-label" }, h("span", {}, row.label), h("span", { class: "set-hint" }, row.detail))), h("span", { class: "vh" }, MARK[row.state].text)),
  );
  return h(
    "aside",
    { class: "tu-aside" },
    h("h2", { class: "set-group-title" }, "What Kaku checks"),
    h("ul", { class: ["set-card", "tu-list"] }, rows),
    h("p", { class: "set-note" }, `Allowed file types: ${extensions.map((extension) => `.${extension}`).join(", ")}. Templates can use only the placeholders listed in the starter theme. `, h("a", { href: STARTER_THEME_ADDRESS, download: "" }, "Download starter theme")),
  );
}

/** Problems found, by file: where each one is and what is wrong. */
export function problemsTable(problems: ThemeCheck["problems"]): HTMLElement {
  return h(
    "div",
    { class: ["set-card", "panel-scroll"] },
    h(
      "table",
      { class: ["tbl", "tu-table"] },
      h("caption", { class: "vh" }, "Problems found, by file"),
      h("thead", {}, h("tr", {}, h("th", { scope: "col", class: "tu-col-file" }, "File"), h("th", { scope: "col", class: "tu-col-where" }, "Where"), h("th", { scope: "col" }, "Problem"))),
      h("tbody", {}, problems.map((problem) => h("tr", {}, h("td", { class: "tu-file" }, problem.file ?? "The zip"), h("td", { class: "tu-where" }, problem.line ? `Line ${problem.line}` : h("span", { class: "tu-whole" }, "Whole file")), h("td", { class: "tu-reason" }, problem.reason)))),
    ),
  );
}

const warningIcon = (): SVGElement =>
  svg("svg", { class: "tu-warning-mark", width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, svg("path", { d: "M12 4 2.8 20h18.4zM12 10v4.5M12 17.4v.1" }));

/** The check's warnings in a card of their own under the result, each with its file. */
export const warningList = (warnings: ThemeCheck["warnings"]): HTMLElement =>
  h("ul", { class: ["set-card", "tu-list"], "aria-label": "Warnings" }, warnings.map((warning) => h("li", { class: ["set-row", "tu-warning"] }, warningIcon(), h("span", { class: "set-label" }, h("span", { class: "tu-file" }, warning.file), h("span", { class: "tu-warning-text" }, warning.text)))));

/** theme.json's categories as outlined pills, as the mockups draw Kind. */
export const categoryPills = (categories: readonly string[] = []): HTMLElement => h("span", { class: "tu-category-pills" }, categories.map((category) => h("span", { class: "tu-category" }, categoryLabel(category))));

const colourText = (modes: readonly string[]): string => (modes.length === 1 ? `${MODE_LABEL[modes[0] as keyof typeof MODE_LABEL] ?? modes[0]} only` : modes.map((mode) => MODE_LABEL[mode as keyof typeof MODE_LABEL] ?? mode).join(" · "));
const fontText = (fonts: { heading: string[]; body: string[] }): string => [...new Set([...fonts.heading, ...fonts.body])].join(", ");

/** One fact as a settings row: the term on the left, the value on the right. */
export const factRow = (term: string, value: Child): HTMLElement => h("div", { class: ["set-row", "tu-fact"] }, h("span", { class: "tu-fact-term" }, term), h("span", { class: "tu-fact-value" }, value));

/** The facts a theme.json declares, with its screenshot on the left when the zip has one. */
export function manifestFacts(version: UploadedVersion): HTMLElement {
  const { manifest } = version;
  const swatches = manifest.accents.map((accent) => {
    const swatch = h("span", { class: "tu-swatch", title: accent, role: "img", "aria-label": accent });
    swatch.style.setProperty("--swatch", accent);
    return swatch;
  });
  return group("From theme.json", [
    h(
      "div",
      { class: "tu-manifest" },
      version.screenshot ? h("div", { class: "tu-manifest-shot" }, themeShot(version.screenshot, manifest.name, true)) : null,
      h(
        "div",
        { class: "tu-facts" },
        factRow("Name", h("strong", {}, manifest.name)),
        factRow("Version", manifest.version),
        factRow("Author", manifest.author),
        factRow("Kind", categoryPills(manifest.categories)),
        factRow("Colour", colourText(manifest.modes)),
        factRow("Accents", swatches),
        factRow("Fonts", fontText(manifest.fonts)),
        factRow("List layouts", manifest.layouts.map((item) => item.label).join(", ")),
      ),
    ),
  ]);
}

export { colourText, fontText };
