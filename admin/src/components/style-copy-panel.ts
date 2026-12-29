// Appearance › Style › Copy styles from… (appearance-style mockup): another theme's colours, type and
// spacing, tried out on the page before they are kept.

import { fontFamiliesOf } from "../../../src/render/style-variables";
import { h, uid } from "../dom";
import { allThemes } from "./appearance-themes";
import { type CopyChoice, copyStyles, donorOf, isRestyled, leftBehind } from "./style-copy";
import { panelFoot, panelHead, type StylePanel, type StyleView } from "./style-view";

export function copyPanel(view: StyleView): StylePanel {
  const { editor } = view;
  const before = editor.snapshot();
  const want: CopyChoice = { colours: true, type: false, spacing: false };
  const others = allThemes().filter((theme) => theme.style && theme.name !== editor.theme.name);
  const changed = others.filter((theme) => isRestyled(theme, editor.store.choicesIn(theme.name)));
  const untouched = others.filter((theme) => !changed.includes(theme));
  const options = (themes: typeof others) => themes.map((theme) => h("option", { value: theme.name }, theme.label));
  const selectId = uid("st-donor");
  const select = h("select", { class: "inp st-wide", id: selectId, onchange: () => draw() }, changed.length ? h("optgroup", { label: "Themes you have changed" }, options(changed)) : null, h("optgroup", { label: "Themes as they come" }, options(untouched)));
  const donor = () => donorOf(others.find((theme) => theme.name === select.value)!, editor.store);

  const check = (key: keyof CopyChoice, name: string, hint: string) => {
    const about = h("small", {}, hint);
    const input = h("input", { type: "checkbox", checked: want[key], onchange: () => {
      want[key] = input.checked;
      draw();
    } });
    return { element: h("label", { class: "st-check" }, input, h("span", {}, name, about)), about };
  };
  const colours = check("colours", "Colours", "The palette and what follows each colour");
  const type = check("type", "Typography", "");
  const spacing = check("spacing", "Spacing", "Space above and below titles, headings and paragraphs");
  const misses = h("ul", {});
  const cannot = h("div", { class: "st-cannot" }, h("b", {}, "What stays behind"), misses);
  const once = h("p", { class: "ap-row-hint" });
  const copy = h("button", { type: "button", class: "btn", onclick: () => view.keep(before, `Styles copied from ${donor().theme.label}. Save changes to put them on your site.`) }, "Copy styles");

  const draw = () => {
    const from = donor();
    editor.restore(before);
    copyStyles(editor, from, want);
    view.moved();
    type.about.textContent = `${new Intl.ListFormat("en-GB").format(fontFamiliesOf(from.settings()))}, with their sizes and weights`;
    const lost = leftBehind(editor, from, want);
    misses.replaceChildren(...lost.map((text) => h("li", {}, text)));
    cannot.hidden = lost.length === 0;
    once.textContent = `This copies once. Later changes here do not touch ${from.theme.label}.`;
    copy.disabled = !Object.values(want).some(Boolean);
  };
  const leave = () => {
    editor.restore(before);
    view.closePanel();
  };
  draw();
  return {
    element: h(
      "section",
      { class: "st-panel", "aria-label": "Copy styles from another theme" },
      panelHead("Copy styles from…", leave),
      h("div", { class: "st-panel-body" }, h("label", { class: "st-label", for: selectId }, "Theme"), select, h("fieldset", { class: "st-choices" }, h("legend", {}, "What to copy"), colours.element, type.element, spacing.element), cannot, once),
      panelFoot(view, h("button", { type: "button", class: "btn2", onclick: leave }, "Cancel"), copy),
    ),
    leave,
  };
}
