// Appearance › Style › Import palette (appearance-style mockup): the colours of a Coolors link, where
// they go in the theme, and what the page looks like with them before anything is kept.

import { type Child, h, uid } from "../dom";
import { icon } from "../icons";
import { EXAMPLE_LINK, type Imported, importRoles, MAX_IMPORTED, paletteFrom, readLink, type Roles, suggestRoles } from "./style-import";
import { picker } from "./style-picker";
import { chip, choice, keepFocus, panelFoot, panelHead, type StylePanel, type StyleView, styled, textButton, toolButton } from "./style-view";

const NEW_COLOUR = "#808080";
const READ_NOTE = "The colours are read from the link itself. Nothing is sent to Coolors.";
type Side = "before" | "after";
/** The link last put to use, so the theme's other colours can be tried with it without pasting it again. */
let lastUsed: { theme: string; mode: string; link: string } | null = null;

export function importPanel(view: StyleView): StylePanel {
  const { editor } = view;
  const before = editor.snapshot();
  const order = importRoles(editor.style!);
  const ownCount = editor.ownColours;
  let swatches: Imported[] = [];
  let roles: Roles = {};
  let side: Side = "after";
  let isAdjusting = false;
  let replacesOwn = false;
  let picked: string | null = null;

  /** Shows the chosen side on the page. The draft holds it until the panel closes. */
  const apply = () => {
    editor.restore(before);
    if (side === "after" && swatches.length) editor.setPalette(paletteFrom(order, roles, swatches), replacesOwn);
    view.moved();
  };
  const leave = () => {
    editor.restore(before);
    view.closePanel();
  };
  const usesOf = (id: string) => order.filter((role) => roles[role] === id).map((role) => editor.swatch(role).name);
  const pick = (id: string | null) => {
    picked = id;
    draw();
  };

  const strip = () =>
    h("ol", { class: "st-strip" }, swatches.map((one, at) => {
      const used = usesOf(one.id).join(", ") || "Not used";
      const button = h("button", { type: "button", class: "st-strip-colour", dataset: { swatch: one.id }, "aria-label": `Colour ${at + 1}, ${one.hex}. ${used}`, "aria-expanded": String(picked === one.id), onclick: () => pick(picked === one.id ? null : one.id) });
      return h("li", {}, styled(button, { "--c": one.hex }), h("span", { class: "st-code" }, one.hex), h("span", { class: "ap-row-hint" }, used));
    }));

  function colourEditor(): HTMLElement | null {
    const at = swatches.findIndex((one) => one.id === picked);
    const one = swatches[at];
    if (!one) return null;
    const used = usesOf(one.id);
    const move = (by: number) => {
      swatches.splice(at + by, 0, ...swatches.splice(at, 1));
      draw();
    };
    const recolour = (hex: string) => {
      one.hex = hex;
      const shown = body.querySelectorAll<HTMLElement>(".st-strip li")[at]!;
      styled(shown.querySelector<HTMLElement>(".st-strip-colour")!, { "--c": hex });
      shown.querySelector(".st-code")!.textContent = hex;
      apply();
    };
    const remove = () => {
      swatches.splice(at, 1);
      pick(null);
    };
    return h(
      "div",
      { class: "st-editor", role: "group", "aria-label": `Colour ${at + 1}` },
      h("div", { class: "st-editor-head" }, h("b", {}, `Colour ${at + 1}`), h("span", {}, toolButton("back", "Move left", () => move(-1), { disabled: at === 0 }), toolButton("chevronRight", "Move right", () => move(1), { disabled: at === swatches.length - 1 }), toolButton("close", "Close", () => pick(null)))),
      picker({ hex: one.hex, was: one.hex, start: () => undefined, set: recolour }),
      used.length ? h("p", { class: "ap-row-hint" }, `Used for ${used.join(", ")}. To remove it, first give ${used.length > 1 ? "those" : "that"} another colour under Adjust colours.`) : textButton("Remove this colour", remove),
    );
  }

  const mapping = () =>
    h("div", { class: "ap-group st-mapping" }, order.map((role) => {
      const chosen = swatches.find((one) => one.id === roles[role]);
      const select = h("select", { class: "inp ap-select" }, h("option", { value: "", selected: !chosen }, "Keep as it is"), swatches.map((one, at) => h("option", { value: one.id, selected: one === chosen }, `${at + 1}: ${one.hex}`)));
      select.addEventListener("change", () => {
        if (select.value) roles[role] = select.value;
        else delete roles[role];
        side = "after";
        draw();
      });
      return h("label", { class: "ap-row" }, h("span", { class: "ap-row-text" }, editor.swatch(role).name), h("span", { class: "st-map" }, chip(chosen?.hex ?? editor.colourOf(role)), select));
    }));

  const verdict = h("div", {});
  view.live(() => {
    const hard = side === "after" ? editor.hardToRead().filter(({ part }) => (editor.sourceOf(part.id).swatch ?? "") in roles || part.on! in roles) : [];
    const names = [...new Set(hard.map(({ part }) => part.name))].slice(0, 2).join(", ");
    verdict.replaceChildren(hard.length ? h("div", { class: "st-warn" }, icon("warning"), h("span", {}, h("b", {}, `Hard to read: ${names}. `), "Choose a colour further from the background, or keep that one as it is.")) : h("p", { class: "ap-row-hint" }, "All text stays easy to read with these colours."));
  });

  const noteId = uid("st-coolors-note");
  const fieldId = uid("st-coolors");
  const note = h("p", { class: "ap-row-hint", id: noteId, role: "status" }, READ_NOTE);
  const body = h("div", { class: "st-import" });
  const use = h("button", { type: "button", class: "btn", disabled: true, onclick: () => {
    side = "after";
    apply();
    const { mode, theme } = editor;
    const other = theme.modes.includes("auto") ? (mode === "light" ? "dark" : "light") : null;
    lastUsed = { theme: theme.name, mode, link: field.value };
    view.keep(before, other ? `Palette in use for the ${mode} colours. To try it on the ${other} ones, switch to them and open Import palette again.` : "Palette in use here. Save changes to put it on your site.");
  } }, "Use palette");

  function draw(): void {
    apply();
    use.disabled = !swatches.length;
    const add = () => {
      const one = { id: uid("colour"), hex: NEW_COLOUR };
      swatches.push(one);
      pick(one.id);
    };
    const own = h("input", { type: "checkbox", checked: replacesOwn, onchange: () => {
      replacesOwn = own.checked;
      draw();
    } });
    const toggleAdjust = () => {
      isAdjusting = !isAdjusting;
      draw();
    };
    const parts: Child[] = [
      strip(),
      swatches.length < MAX_IMPORTED ? textButton("Add a colour", add) : null,
      colourEditor(),
      h("div", { class: "st-between" }, h("b", {}, `Suggested for ${editor.theme.label}’s ${editor.mode} colours`), choice<Side>("Compare", side, [{ value: "before", label: "Before" }, { value: "after", label: "After" }], (value) => {
        side = value;
        draw();
      })),
      verdict,
      h("button", { type: "button", class: "st-link st-adjust", "aria-expanded": String(isAdjusting), onclick: toggleAdjust }, "Adjust colours", icon(isAdjusting ? "chevronDown" : "chevronRight")),
      isAdjusting ? mapping() : null,
      ownCount ? h("label", { class: "st-check" }, own, h("span", {}, `Also replace the ${ownCount === 1 ? "colour" : `${ownCount} colours`} you set under Advanced`)) : null,
    ];
    keepFocus(body, () => body.replaceChildren(...(swatches.length ? [h("div", { class: "st-import-parts" }, parts)] : [])));
  }

  const field = h("input", { class: "inp st-wide", id: fieldId, placeholder: EXAMPLE_LINK, inputmode: "url", spellcheck: "false", autocomplete: "off", "aria-describedby": noteId });
  const read = () => {
    const found = readLink(field.value);
    const error = field.value.trim() && "error" in found ? found.error : "";
    field.toggleAttribute("aria-invalid", Boolean(error));
    note.toggleAttribute("data-bad", Boolean(error));
    // Without a link that has colours, those of the link before go too: Use palette takes only what the field says.
    swatches = "colours" in found ? found.colours.map((hex) => ({ id: uid("colour"), hex })) : [];
    editor.restore(before);
    roles = swatches.length ? suggestRoles(editor, swatches) : {};
    side = "after";
    picked = null;
    draw();
    note.textContent = error || (swatches.length ? `${swatches.length} ${swatches.length === 1 ? "colour" : "colours"}, in the link’s order. Click one to change it.` : READ_NOTE);
  };
  field.addEventListener("input", read);
  if (lastUsed && lastUsed.theme === editor.theme.name && lastUsed.mode !== editor.mode) {
    field.value = lastUsed.link;
    read();
  }

  return {
    element: h(
      "section",
      { class: "st-panel", "aria-label": "Import palette" },
      panelHead("Import palette", leave),
      h("div", { class: "st-panel-body" }, h("label", { class: "st-label", for: fieldId }, "Paste a Coolors link"), field, note, body),
      panelFoot(view, h("button", { type: "button", class: "btn2", onclick: leave }, "Cancel"), use),
    ),
    leave,
  };
}
