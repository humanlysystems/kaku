// Pieces the upload screen (ThemeUploadCheckFailed and ThemeUploadCheckPassed mockups) and the uploaded
// theme's page (ThemeUploadedDetail mockup) share: the frame with "← Themes", the check list, the
// problems table, the warnings and the facts read from theme.json.

import { type Child, h, s as svg } from "../dom";
import { href } from "../router";
import { MODE_LABEL } from "./appearance-themes";
import { group } from "./settings-rows";
import { pageHead } from "./ui";
import { kindText, STARTER_THEME_ADDRESS, themeShot, type UploadedVersion } from "./uploaded-themes";

/** The check as POST /appearance/themes/check answers it (ThemeCheck in src/theme-upload/check.ts). */
export interface ThemeCheck {
  passed: boolean;
  zipBytes: number;
  fileCount: number;
  unpackedBytes: number;
  rows: { key: string; label: string; detail: string; state: "passed" | "failed" | "skipped" }[];
  problems: { file: string | null; line: number | null; reason: string }[];
  warnings: { file: string; text: string }[];
}

export interface CheckResponse {
  check: ThemeCheck;
  version: UploadedVersion | null;
  newVersionOf: { id: string; name: string; version: string } | null;
}

/** "← Themes", then the page head with Appearance above the title. */
export const themeFrame = (title: string, actions: Child[], main: Child[]): HTMLElement =>
  h("div", { class: "tu-stack" }, h("a", { class: "int-back", href: href("/appearance") }, "← Themes"), pageHead(title, { kicker: "Appearance", actions }), main);

const MARK: Record<ThemeCheck["rows"][number]["state"], { path: string; colour: string; text: string }> = {
  passed: { path: "m5 12.5 4.5 4.5L19 7.5", colour: "tu-mark-ok", text: "Passed" },
  failed: { path: "M6.5 6.5l11 11M17.5 6.5l-11 11", colour: "tu-mark-failed", text: "Failed" },
  skipped: { path: "M6 12h12", colour: "tu-mark-skipped", text: "Not checked" },
};

const mark = (state: keyof typeof MARK): SVGElement =>
  svg("svg", { class: `tu-mark ${MARK[state].colour}`, width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, svg("path", { d: MARK[state].path }));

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
      h("caption", { class: "tu-caption" }, "Problems found, by file"),
      h("thead", {}, h("tr", {}, ["File", "Where", "Problem"].map((heading) => h("th", { scope: "col" }, heading)))),
      h("tbody", {}, problems.map((problem) => h("tr", {}, h("td", { class: "tu-path" }, problem.file ?? "The zip"), h("td", { class: "tu-where" }, problem.line ? `Line ${problem.line}` : "Whole file"), h("td", {}, problem.reason)))),
    ),
  );
}

export const warningList = (warnings: ThemeCheck["warnings"]): HTMLElement =>
  h("ul", { class: "tu-warnings" }, warnings.map((warning) => h("li", {}, h("span", { class: "tu-path" }, warning.file), h("span", {}, warning.text))));

const colourText = (modes: readonly string[]): string => (modes.length === 1 ? `${MODE_LABEL[modes[0] as keyof typeof MODE_LABEL] ?? modes[0]} only` : modes.map((mode) => MODE_LABEL[mode as keyof typeof MODE_LABEL] ?? mode).join(" · "));
const fontText = (fonts: { heading: string[]; body: string[] }): string => [...new Set([...fonts.heading, ...fonts.body])].join(", ");

const fact = (term: string, value: Child): HTMLElement => h("div", { class: "tu-fact" }, h("span", { class: "tu-fact-term" }, term), h("span", { class: "tu-fact-value" }, value));

/** The facts a theme.json declares, with its screenshot when the zip has one. */
export function manifestFacts(version: UploadedVersion): HTMLElement {
  const { manifest } = version;
  const swatches = h("span", { class: "tu-swatches" }, manifest.accents.map((accent) => {
    const swatch = h("span", { class: "tu-swatch", title: accent, role: "img", "aria-label": accent });
    swatch.style.setProperty("--swatch", accent);
    return swatch;
  }));
  return group("From theme.json", [
    h(
      "div",
      { class: "tu-manifest" },
      version.screenshot ? themeShot(version.screenshot, manifest.name, true) : null,
      h(
        "div",
        { class: "tu-facts" },
        fact("Name", manifest.name),
        fact("Version", manifest.version),
        fact("Author", manifest.author),
        fact("Kind", kindText(manifest.categories)),
        fact("Colour", colourText(manifest.modes)),
        fact("Accents", swatches),
        fact("Fonts", fontText(manifest.fonts)),
        fact("List layouts", manifest.layouts.map((item) => item.label).join(", ")),
      ),
    ),
  ]);
}

export { colourText, fontText };
