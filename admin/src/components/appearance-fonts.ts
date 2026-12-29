// Appearance › Style › Your fonts and its upload dialog (AppearanceStyleText and
// AppearanceStyleFontUpload mockups). Uploads and removals save at once, outside the Style draft:
// the files go to the server as they are, and the font lists have a family as soon as it exists.

import { KAKU_FONTS } from "../../../src/fonts/catalogue";
import { STYLE_PARTS, type StylePartId } from "../../../src/render/style-parts";
import { api } from "../api";
import { type Child, h, uid } from "../dom";
import type { AppearanceSettings, AppearanceStore, UploadedFont } from "./appearance-state";
import { group, row } from "./appearance-parts";
import { allThemes } from "./appearance-themes";
import { rowButton } from "./settings-rows";
import { busy, button, confirmDialog, errorMessage, showDialog, showFieldError, toast } from "./ui";

type FontStyle = UploadedFont["styles"][number];
const STYLES: { style: FontStyle; label: string; weight: string; slant: string }[] = [
  { style: "regular", label: "Regular", weight: "400", slant: "normal" },
  { style: "italic", label: "Italic", weight: "400", slant: "italic" },
  { style: "bold", label: "Bold", weight: "700", slant: "normal" },
];
/** The server's limit for one file (FONT_LIMITS.fileBytes in src/config.ts); the server checks it again. */
const FILE_BYTES = 2 * 1024 * 1024;
const FAMILY_NAME_CHARS = 60;

const kilobytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** "Regular, italic and bold", "Regular and italic" or "Regular". */
export function stylesText(styles: readonly FontStyle[]): string {
  return listed(STYLES.filter((item) => styles.includes(item.style)).map((item, index) => (index === 0 ? item.label : item.label.toLowerCase())));
}

type FontChoices = Pick<AppearanceSettings, "headingFont" | "bodyFont" | "styles">;

/** Everything drawn in a font: "headings", "body text" and single parts such as "captions". */
function usesIn({ family }: UploadedFont, { headingFont, bodyFont, styles }: FontChoices): string[] {
  const parts = Object.entries(styles?.type ?? {}).filter(([, type]) => type.font === family).map(([id]) => STYLE_PARTS[id as StylePartId].name.replace(/^./, (first) => first.toLowerCase()));
  return [...(headingFont === family ? ["headings"] : []), ...(bodyFont === family ? ["body text"] : []), ...parts];
}

const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? ""));

/** What uses a font: "headings and captions", then the other themes that keep it for when they are used again. */
export function fontUses(store: AppearanceStore, font: UploadedFont, choices: FontChoices = store.appearance): string[] {
  const others = allThemes().flatMap(({ name, label }) => {
    const kept = name === store.appearance.theme ? undefined : store.choicesIn(name);
    const uses = kept ? usesIn(font, kept) : [];
    return uses.length ? [`${listed(uses)} in ${label}`] : [];
  });
  return [...usesIn(font, choices), ...others];
}

const registered = new Set<string>();

/** The files of an uploaded family, where Kaku serves them. */
export const uploadedFaces = (font: UploadedFont): { family: string; weight: string; slant: string; url: string }[] =>
  STYLES.filter(({ style }) => font.styles.includes(style)).map(({ style, weight, slant }) => ({ family: font.family, weight, slant, url: `/_kaku/uploaded-fonts/${font.id}/${style}.woff2` }));

/**
 * Makes an uploaded family usable in the admin's own previews. FontFace loads from the site's own
 * address, which the admin's font-src allows; a family drawn by a stylesheet would need inline CSS,
 * which the admin's policy refuses.
 */
export function registerFonts(fonts: readonly UploadedFont[]): void {
  for (const font of fonts)
    for (const { family, weight, slant, url } of uploadedFaces(font)) {
      if (registered.has(url)) continue;
      registered.add(url);
      const loaded = new FontFace(family, `url("${url}") format("woff2")`, { weight, style: slant });
      document.fonts.add(loaded);
      // A face that fails to load leaves the preview in the fallback font; there is nothing to show.
      loaded.load().catch(() => undefined);
    }
}

/** Makes the fonts Kaku ships usable in the admin. The browser fetches one when a text on the screen uses it. */
export function registerKakuFonts(): void {
  for (const [family, faces] of Object.entries(KAKU_FONTS))
    for (const { weight, slant, url, range } of faces) {
      if (registered.has(url)) continue;
      registered.add(url);
      document.fonts.add(new FontFace(family, `url("${url}") format("woff2")`, { weight, style: slant, ...(range ? { unicodeRange: range } : {}) }));
    }
}

/** The sample line, set in an uploaded family. The family is data, so it is set at run time. */
function sample(family: string, children: Child[], extraClass: string): HTMLElement {
  const element = h("span", { class: extraClass }, children);
  element.style.fontFamily = `"${family}", var(--font-writing)`;
  return element;
}

function fontRow(store: AppearanceStore, font: UploadedFont, redraw: () => void): HTMLElement {
  const uses = fontUses(store, font);
  const meta = [stylesText(font.styles), `${font.styles.length} WOFF2 ${font.styles.length === 1 ? "file" : "files"}, ${kilobytes(font.bytes)}`, uses.length ? `Used for ${listed(uses)}` : null].filter(Boolean).join(" · ");
  const remove: HTMLButtonElement = rowButton("Remove", () => void removeFont(store, font, remove, redraw), { danger: true, ariaLabel: `Remove ${font.family}` });
  return h(
    "div",
    { class: ["ap-row", "ap-font-row"] },
    h("span", { class: "ap-font-text" }, h("span", { class: "ap-font-name" }, font.family), sample(font.family, ["The first hour sets the pace for the ", h("em", {}, "rest of the day"), "."], "ap-font-sample"), h("span", { class: "ap-row-hint" }, meta)),
    remove,
  );
}

/**
 * Removes a font. The server switches a text that used it back to the theme's font and publishes
 * that; the draft takes the same values, so Save changes does not send the removed family again.
 */
async function removeFont(store: AppearanceStore, font: UploadedFont, control: HTMLButtonElement, redraw: () => void): Promise<void> {
  // What is saved and what the draft has on top of it: both lose the font.
  const uses = [...new Set([...fontUses(store, font, store.saved.appearance), ...fontUses(store, font)])];
  const confirmed = await confirmDialog({ title: `Remove ${font.family}?`, text: uses.length ? `It leaves Your fonts. Earlier site versions keep the files they were built with. It is used for ${listed(uses)}, which switch back to the theme’s font.` : "It leaves Your fonts. Earlier site versions keep the files they were built with.", confirm: "Remove", danger: true });
  if (!confirmed) return;
  await busy(control, async () => {
    const result = await api.delete<{ appearance: AppearanceSettings }>(`/appearance/fonts/${font.id}`);
    store.fontRemoved(font, result.appearance);
    toast(`Removed ${font.family}.`);
    redraw();
    store.changed();
  });
}

/** Your fonts: one row per uploaded family, then the upload button. */
export function yourFontsGroup(store: AppearanceStore, redraw: () => void): HTMLElement {
  registerFonts(store.fonts);
  const rows = store.fonts.map((font) => fontRow(store, font, redraw));
  const empty = store.fonts.length === 0 ? row(h("span", { class: "ap-row-hint" }, "No fonts uploaded")) : null;
  const upload = h("button", { type: "button", class: "ap-add", onclick: () => void uploadDialog(store, redraw) }, "+ Upload a font");
  return group(
    "Your fonts",
    [...rows, empty, row(upload)],
    "WOFF2 files, kept in your site’s own storage and served from your address, never a font service. Removing a font that is in use switches that text back to the theme’s font. Check that the font’s licence allows use on a website.",
  );
}

interface ChosenFiles {
  files: Map<FontStyle, File>;
}

/** One row of the Files list: the style, the chosen file and its size, and Choose file or Replace. */
function fileRow(chosen: ChosenFiles, item: (typeof STYLES)[number], onChange: () => void): HTMLElement {
  const input = h("input", { type: "file", accept: ".woff2,font/woff2", class: "vh", tabindex: -1, "aria-hidden": "true" });
  const detail = h("span", { class: "ap-file-detail" });
  const pick = rowButton("", () => input.click());
  const draw = () => {
    const file = chosen.files.get(item.style);
    detail.replaceChildren(...(file ? [h("span", { class: "ap-file-name" }, file.name), h("span", { class: "ap-row-hint" }, kilobytes(file.size))] : [h("span", { class: "ap-row-hint" }, "No file")]));
    pick.textContent = file ? "Replace" : "Choose file";
    pick.setAttribute("aria-label", `${file ? "Replace" : "Choose"} the ${item.style} file`);
  };
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > FILE_BYTES) toast(`The ${item.style} file is larger than ${FILE_BYTES / 1024 / 1024} MB.`, "error");
    else chosen.files.set(item.style, file);
    input.value = "";
    draw();
    onChange();
  });
  draw();
  return h("div", { class: "ap-file-row" }, h("span", { class: "ap-file-style" }, item.label), detail, pick, input);
}

/** The preview line in the chosen files, loaded straight from them before anything is uploaded. */
async function previewFaces(family: string, chosen: ChosenFiles): Promise<void> {
  for (const item of STYLES) {
    const file = chosen.files.get(item.style);
    if (!file) continue;
    const face = new FontFace(family, await file.arrayBuffer(), { weight: item.weight, style: item.slant });
    try {
      document.fonts.add(await face.load());
    } catch {
      // A file the browser cannot read as a font previews in the fallback; the server refuses it on upload.
    }
  }
}

function uploadDialog(store: AppearanceStore, redraw: () => void): Promise<void> {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const chosen: ChosenFiles = { files: new Map() };
  // The preview needs a family name of its own, so a half-typed name never replaces a real font.
  const previewFamily = `kaku-preview-${uid("font")}`;
  const nameId = uid("font-name");
  const nameInput = h("input", { id: nameId, class: "inp", type: "text", maxlength: FAMILY_NAME_CHARS, autocomplete: "off", "aria-describedby": `${nameId}-hint` });
  const filesList = h("div", { class: "ap-file-list" });
  const previewLine = sample(previewFamily, ["Notes on slow mornings, ", h("em", {}, "the kettle first")], "ap-font-preview");
  previewLine.setAttribute("aria-hidden", "true");
  const refreshPreview = () => void previewFaces(previewFamily, chosen);
  filesList.append(...STYLES.map((item) => fileRow(chosen, item, refreshPreview)));
  const titleId = uid("dialog");
  const dialog = h("dialog", { class: ["dialog", "ap-font-dialog"], "aria-labelledby": titleId });
  return new Promise((resolve) => {
    const close = () => {
      dialog.close();
      dialog.remove();
      returnFocus?.focus();
      resolve();
    };
    const submit = button("Upload font", () => undefined, { type: "submit" });
    const form = h(
      "form",
      {
        class: "dialog-body",
        onsubmit: (event: SubmitEvent) => {
          event.preventDefault();
          void send(store, nameInput, chosen, submit, form, filesList).then((font) => {
            if (!font) return;
            close();
            toast(`Uploaded ${font.family}.`);
            redraw();
          });
        },
      },
      h("h2", { class: "dialog-title", id: titleId }, "Upload a font"),
      h("div", { class: "fld" }, h("label", { for: nameId }, "Family name"), nameInput, h("span", { class: "hint", id: `${nameId}-hint` }, "The name shown where you choose a font.")),
      h("fieldset", { class: "ap-file-set" }, h("legend", {}, "Files"), filesList, h("span", { class: "ap-row-hint" }, "WOFF2 only. Regular is required. Without an italic or bold file, browsers slant or thicken the regular one.")),
      h("div", { class: "ap-font-preview-field" }, h("span", { class: "ap-font-preview-label" }, "Preview"), previewLine),
      h("div", { class: "dialog-actions" }, button("Cancel", close, { kind: "btn2" }), submit),
    );
    dialog.append(form);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    showDialog(dialog);
    nameInput.focus();
  });
}

/** Shows a message beside the field it is about, as a server refusal would, and returns null. */
function problem(form: HTMLElement, field: HTMLElement, message: string): null {
  for (const old of form.querySelectorAll(".field-error")) old.remove();
  field.setAttribute("aria-invalid", "true");
  field.insertAdjacentElement("afterend", h("span", { class: "field-error", role: "alert" }, message));
  field.focus();
  return null;
}

/** Uploads the family; returns it, or null after showing why it was refused. */
async function send(store: AppearanceStore, nameInput: HTMLInputElement, chosen: ChosenFiles, control: HTMLButtonElement, form: HTMLElement, filesList: HTMLElement): Promise<UploadedFont | null> {
  const family = nameInput.value.trim();
  if (!family) return problem(form, nameInput, "Give the font a family name.");
  if (!chosen.files.has("regular")) return problem(form, filesList, "Choose the regular file. It is the one every font needs.");
  const body = new FormData();
  body.set("family", family);
  for (const [style, file] of chosen.files) body.set(style, file);
  control.disabled = true;
  try {
    const { font } = await api.form<{ font: UploadedFont }>("/appearance/fonts", body);
    store.fonts = [...store.fonts, font].sort((a, b) => a.family.localeCompare(b.family));
    registerFonts([font]);
    return font;
  } catch (error) {
    if (!showFieldError(form, error, { family: nameInput, files: filesList })) toast(errorMessage(error), "error");
    return null;
  } finally {
    control.disabled = false;
  }
}
