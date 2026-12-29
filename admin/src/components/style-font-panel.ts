// Appearance › Style › the font panel (appearance-style mockup): the theme's fonts, the uploaded ones and
// every font Kaku ships, each written in its own letters. A font is fetched when its card comes into view.

import { DEVICE_FONTS, KAKU_FONTS } from "../../../src/fonts/catalogue";
import { type Child, h } from "../dom";
import { stylesText } from "./appearance-fonts";
import { isDeviceFont, weightsOf } from "./style-editor";
import { panelFoot, panelHead, type StylePanel, type StyleView, styled, textButton } from "./style-view";

const DEVICE_NOTES: Record<string, string> = { Charter: "Serif, on Apple devices", Georgia: "Serif, on most devices" };
/** Beside the catalogue's own fonts, which list the weights they have as files. */
const hasRange = (font: string): boolean => (KAKU_FONTS[font] ?? []).some(({ weight }) => weight.includes(" "));

function aboutFont(view: StyleView, font: string): string {
  const upload = view.editor.store.fonts.find(({ family }) => family === font);
  if (upload) return stylesText(upload.styles);
  if (isDeviceFont(font)) return `${DEVICE_NOTES[font] ?? "On some devices"}. Only on devices that have it`;
  if (!Object.hasOwn(KAKU_FONTS, font)) return "Comes with the theme";
  const count = weightsOf(font, []).length;
  return hasRange(font) ? "Every weight" : `${count} ${count === 1 ? "weight" : "weights"}`;
}

export function fontPanel(view: StyleView, label: string, current: string, pick: (font: string) => void): StylePanel {
  const { theme, store } = view.editor;
  const lists = h("div", { class: "st-fonts" });
  const recommended = [...new Set([...theme.fonts.heading, ...theme.fonts.body])];
  const uploads = store.uploadedFamilies();
  const all = [...Object.keys(KAKU_FONTS), ...DEVICE_FONTS].filter((font) => !recommended.includes(font)).sort((a, b) => a.localeCompare(b));
  const inView = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      styled(target as HTMLElement, { "font-family": `"${target.textContent}", serif` });
      inView.unobserve(target);
    }
  });

  const card = (font: string) => {
    const sample = h("span", { class: "st-font-sample" }, font);
    inView.observe(sample);
    const choose = () => {
      current = font;
      pick(font);
      for (const other of lists.querySelectorAll("button[aria-pressed]")) other.setAttribute("aria-pressed", String(other === button));
      button.focus({ preventScroll: true });
    };
    const button = h("button", { type: "button", class: "st-font-card", "aria-pressed": String(font === current), onclick: choose }, sample, h("span", { class: "ap-row-hint" }, aboutFont(view, font)));
    return button;
  };
  const search = h("input", { class: "inp st-wide", type: "search", placeholder: "Search fonts", "aria-label": "Search fonts", oninput: () => fill() });
  const fill = () => {
    const wanted = search.value.trim().toLowerCase();
    const part = (title: string, fonts: readonly string[], extra: Child = null) => {
      const found = fonts.filter((font) => font.toLowerCase().includes(wanted));
      return found.length || (extra && !wanted) ? [h("section", {}, h("h3", {}, title), found.map(card), wanted ? null : extra)] : [];
    };
    const upload = textButton("Upload a font", () => {
      view.closePanel();
      view.showUploads();
    });
    const parts = [...part(`Recommended for ${theme.label}`, recommended), ...part("Your uploads", uploads, upload), ...part("All Kaku fonts", all)];
    lists.replaceChildren(...(parts.length ? parts : [h("p", { class: "ap-row-hint", role: "status" }, `No font matches “${search.value.trim()}”.`)]));
  };
  fill();
  const leave = () => {
    inView.disconnect();
    view.closePanel();
  };
  const title = `Font for ${label.toLowerCase()}`;
  return {
    element: h("section", { class: "st-panel", "aria-label": title }, panelHead(title, leave), h("div", { class: "st-panel-body" }, search, lists), panelFoot(view, h("button", { type: "button", class: "btn2", onclick: leave }, "Done"))),
    leave,
  };
}
