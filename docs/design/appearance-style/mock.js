// The Style mock's screen. It works on captured pages of a Minimal site and talks to no server.
let stage = "live", open = null, openGroup = null, openItem = null, showMore = false, view = "controls", panel = null;
let picking = false, comparing = false, scrolled = 0, timers = [], mayFail = query.has("fail");
const FONTS = window.MOCK_FONTS;
const FACES = FONTS.faces.map(([family, file, weight]) => `@font-face{font-family:"${family}";src:url("${new URL(`assets/fonts/${file}`, location.href)}") format("woff2");font-weight:${weight};font-display:swap}`).join("");
const inFont = (font) => ({ vars: { "font-family": `"${font}", serif` } });

/** Runs one change as one Undo step. */
function change(work) { step(); work(); redraw(); }
function travel(from, to) {
  if (!from.length || panel) return;
  to.push(JSON.stringify(draft));
  draft = JSON.parse(from.pop());
  redraw();
}

/* ---------- The preview: real pages of the site ---------- */
const frame = h("iframe.st-site", { title: "Preview of your site", src: "site/post.html" });
const shell = h("div.st-shell", { "data-width": "desktop" }, frame);

function typeRule(selector, type) {
  const rule = [type.font && `font-family:"${type.font}",serif`, type.size && `font-size:${type.size / 16}rem`, type.weight && `font-weight:${type.weight}`, type.line && `line-height:${type.line}`, type.letter && `letter-spacing:${type.letter}em`, type.above !== undefined && `margin-top:${type.above / 16}rem`, type.below !== undefined && `margin-bottom:${type.below / 16}rem`];
  return `${selector}{${rule.filter(Boolean).join(";")}}`;
}
function paint() {
  const doc = frame.contentDocument;
  if (!doc?.head) return;
  let sheet = $("#draft", doc);
  if (!sheet) {
    sheet = doc.createElement("style");
    sheet.id = "draft";
    doc.head.append(sheet);
  }
  const shown = draft;
  if (comparing) draft = { ...original(), siteMode: shown.siteMode };
  const lines = [FACES, `:root{${PALETTE.map((one) => `${VARS[one.id]}:${colourOf(one.id)}`).join(";")};--font-heading:"${draft.fonts.heading}";--font-body:"${draft.fonts.body}"}`];
  for (const element of ELEMENTS) {
    lines.push(`${element.css[0]}{${element.css[1]}:${sourceOf(element).hex}}`);
    if (draft.type[element.id]) lines.push(typeRule(element.css[0], draft.type[element.id]));
  }
  lines.push("[data-lit]{outline:2px solid #2563EB!important;outline-offset:4px;border-radius:2px}");
  if (picking) lines.push("*{cursor:crosshair!important}[data-near]{outline:1.5px dashed #2563EB!important;outline-offset:3px}");
  doc.documentElement.dataset.mode = mode();
  doc.documentElement.dataset.textSize = draft.size;
  sheet.textContent = lines.join("\n");
  draft = shown;
}
const LIT_FOR_MS = 2200;
/** Outlines the elements on the page for a moment. */
function lightUp(elements) {
  const doc = frame.contentDocument, found = elements.flatMap((one) => $$(one.css[0], doc)).filter((node) => node.offsetParent);
  $$("[data-lit]", doc).forEach((node) => delete node.dataset.lit);
  found.forEach((node) => (node.dataset.lit = ""));
  found[0]?.scrollIntoView({ block: "center", behavior: "smooth" });
  setTimeout(() => found.forEach((node) => delete node.dataset.lit), LIT_FOR_MS);
}
function depthOf(node) { let depth = 0; for (let up = node; up; up = up.parentElement) depth += 1; return depth; }
/** The closest thing under the pointer that has controls. */
function elementAt(target) {
  const found = ELEMENTS.filter((one) => one.id !== "body" && target.closest?.(one.css[0]));
  found.sort((a, b) => depthOf(target.closest(b.css[0])) - depthOf(target.closest(a.css[0])) || Number(b.css[1] === "color") - Number(a.css[1] === "color"));
  return found[0] ?? elementOf("body");
}
frame.addEventListener("load", () => {
  const doc = frame.contentDocument;
  fit();
  measureTypes();
  paint();
  doc.addEventListener("mouseover", (event) => {
    $$("[data-near]", doc).forEach((node) => delete node.dataset.near);
    if (picking) event.target.closest(elementAt(event.target).css[0])?.setAttribute("data-near", "");
  });
  doc.addEventListener("click", (event) => {
    if (picking) {
      event.preventDefault();
      return openElement(elementAt(event.target).id);
    }
    const to = event.target.closest("a")?.getAttribute("href");
    if (to && !to.startsWith("#") && !["home.html", "post.html"].includes(to)) event.preventDefault();
  });
});
/** Fills in each element's font, size, weight, line height and spacing from the page itself, before the draft changes it. */
function measureTypes() {
  const doc = frame.contentDocument;
  for (const element of ELEMENTS.filter((one) => one.type && !one.isMeasured)) {
    const node = $(element.css[0], doc);
    if (!node) continue;
    const look = frame.contentWindow.getComputedStyle(node), size = parseFloat(look.fontSize);
    const family = look.fontFamily.split(",")[0].replaceAll('"', "").trim();
    Object.assign(element, { isMeasured: true, family, type: [Math.round(size), Number(look.fontWeight), Math.round((parseFloat(look.lineHeight) / size) * 100) / 100], letter: Math.round(((parseFloat(look.letterSpacing) || 0) / size) * 100) / 100, above: Math.round(parseFloat(look.marginTop)), below: Math.round(parseFloat(look.marginBottom)) });
  }
}
const DESKTOP = 1040, PHONE = 390;
function fit() {
  const room = shell.clientWidth, desktop = shell.dataset.width === "desktop" && innerWidth > 900;
  const wide = desktop ? Math.max(room, DESKTOP) : Math.min(PHONE, room), scale = Math.min(1, room / wide);
  Object.assign(frame.style, { width: `${wide}px`, height: `${shell.clientHeight / scale}px`, transform: `scale(${scale})`, left: `${(room - wide * scale) / 2}px` });
}
new ResizeObserver(fit).observe(shell);

/* ---------- Small pieces ---------- */
const chip = (hex) => h("span.st-dot", { vars: { "--c": hex }, "aria-hidden": "true" });
function segmented(label, value, choices, pick) {
  const name = uid();
  return h("div.seg", { role: "radiogroup", "aria-label": label }, choices.map(([key, text]) => h("label", {}, h("input", { type: "radio", name, value: key, checked: key === value, onchange: () => pick(key) }), h("span", {}, text))));
}
const row = (label, hint, control) => h("div.ap-row", {}, h("span.ap-row-text", {}, label, hint && h("span.ap-row-hint", {}, hint)), control);
const card = (title, note, ...rows) => h("section.ap-section", {}, h("h2.ap-section-title", {}, title), h("div.ap-group", {}, rows), note && h("p.ap-note", {}, note));
const link = (text, action, props = {}) => h("button.st-link", { type: "button", onclick: action, ...props }, text);
const tool = (path, label, action, props = {}) => h("button.st-tool", { type: "button", "aria-label": label, title: label, onclick: action, ...props }, icon(path));
const within = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** The colour picker: a square for strength and brightness, a hue slider, and the hex value. */
function picker({ hex, was, set, start = () => undefined }) {
  let [hue, s, v] = hsv(hex), begun = false;
  const knob = h("span.st-knob"), plane = h("div.st-plane", { tabindex: 0, role: "slider", "aria-label": "Strength and brightness", "aria-valuemin": 0, "aria-valuemax": 100 }, knob);
  const slide = h("input.st-hue", { type: "range", min: 0, max: 359, "aria-label": "Hue" });
  const field = h("input.inp.st-hex", { value: hex, "aria-label": "Hex colour", spellcheck: "false", maxlength: 7 });
  const newer = h("span.st-half");
  const show = (typed) => {
    const shown = typed ?? fromHsv(hue, s, v);
    plane.style.setProperty("--hue", `hsl(${hue} 100% 50%)`);
    Object.assign(knob.style, { left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: shown });
    plane.setAttribute("aria-valuenow", Math.round(s * 100));
    plane.setAttribute("aria-valuetext", `Strength ${Math.round(s * 100)}, brightness ${Math.round(v * 100)}`);
    slide.value = hue;
    newer.style.background = shown;
    if (!typed) field.value = shown;
    return shown;
  };
  const moved = (typed) => {
    if (!begun) start();
    begun = true;
    set(show(typed));
  };
  const drag = (event) => {
    const box = plane.getBoundingClientRect();
    s = within((event.clientX - box.left) / box.width);
    v = 1 - within((event.clientY - box.top) / box.height);
    moved();
  };
  plane.addEventListener("pointerdown", (event) => { plane.setPointerCapture(event.pointerId); begun = false; drag(event); });
  plane.addEventListener("pointermove", (event) => plane.hasPointerCapture(event.pointerId) && drag(event));
  plane.addEventListener("keydown", (event) => {
    const by = event.shiftKey ? 0.1 : 0.02, to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] }[event.key];
    if (!to) return;
    event.preventDefault();
    s = within(s + to[0]);
    v = within(v + to[1]);
    moved();
  });
  slide.addEventListener("pointerdown", () => (begun = false));
  slide.addEventListener("input", () => { hue = Number(slide.value); moved(); });
  field.addEventListener("focus", () => (begun = false));
  field.addEventListener("input", () => {
    const typed = field.value.trim().replace(/^#?/, "#").toUpperCase(), isWhole = /^#[0-9A-F]{6}$/.test(typed);
    field.toggleAttribute("aria-invalid", !isWhole);
    if (!isWhole) return;
    [hue, s, v] = hsv(typed);
    moved(typed);
  });
  show(hex);
  return h("div.st-picker", {}, plane, slide, h("div.st-values", {}, field, h("span.st-compare", { title: "Before and now" }, h("span.st-half", { vars: { background: was } }), newer)));
}

/** Warnings for texts that are hard to read, each with a shade that reads. */
function warnings(only) {
  const found = hardToRead().filter(([one]) => only(one)), sameColour = ([a], [b]) => sourceOf(a).swatch && sourceOf(a).swatch === sourceOf(b).swatch && a.on === b.on;
  // One warning for all the texts that share a colour and a background: the same shade mends them together.
  return found.filter((one, at) => found.findIndex((other) => other === one || sameColour(other, one)) === at).slice(0, 2).map((shown) => {
    const [one, ratio, ground] = shown, names = found.filter((other) => other === shown || sameColour(other, shown)).map(([other]) => other.name).join(", ");
    const better = readable(sourceOf(one).hex, ground);
    const use = () => change(() => {
      const { swatch } = sourceOf(one);
      if (swatch) now().palette[swatch] = better;
      else now().own[one.id] = { hex: better };
    });
    return h("div.st-warn", {}, icon(ICONS.warn), h("span", {}, h("b", {}, `${names}: hard to read. `), `${ratio.toFixed(1)} to 1 on ${swatchOf(one.on).name.toLowerCase()}, and small text needs ${SMALL_TEXT}.`), h("button.btn2.st-small", { type: "button", onclick: use }, chip(better), "Use this shade"));
  });
}

/* ---------- The palette ---------- */
const main = h("div.st-main"), kept = [];
const changedColours = () => PALETTE.filter((one) => now().palette[one.id] && now().palette[one.id] !== one[mode()]).length + Object.keys(now().own).length;

function swatchButton(one) {
  const hex = colourOf(one.id), isOpen = open === one.id, isHard = hardToRead().some(([element]) => sourceOf(element).swatch === one.id);
  const press = () => { open = isOpen ? null : one.id; redraw(); $(`[data-swatch="${one.id}"]`)?.focus({ preventScroll: true }); if (open) $(".st-grid .st-editor").scrollIntoView({ block: innerWidth > 900 ? "nearest" : "start", behavior: "smooth" }); };
  return h("button.st-swatch", { type: "button", "aria-expanded": String(isOpen), "aria-label": `${one.name}, ${hex}${isHard ? ", hard to read" : ""}`, "data-swatch": one.id, onclick: press }, h("span.st-colour", { vars: { "--c": hex } }, isHard && h("span.st-flag", {}, icon(ICONS.warn))), h("span.st-name", {}, one.name), h("span.st-code", {}, hex));
}
/** A drag repaints the page and its swatch only; the picker under the pointer stays as it is. */
function dragged(id, hex) {
  paint();
  const button = $(`[data-swatch="${id}"]`);
  $(".st-colour", button).style.setProperty("--c", hex);
  $(".st-code", button).textContent = hex;
  $$(".st-preset").forEach((preset) => preset.setAttribute("aria-pressed", String(preset.style.getPropertyValue("--c") === hex)));
  head();
}
function editor(one) {
  const { id } = one, before = colourOf(id), uses = ELEMENTS.filter((element) => sourceOf(element).swatch === id), apart = ELEMENTS.filter((element) => element.swatch === id && !sourceOf(element).follows && sourceOf(element).swatch !== id);
  const notes = h("div.st-notes"), warn = () => notes.replaceChildren(...warnings((element) => sourceOf(element).swatch === id || element.on === id));
  warn();
  const showOnPage = () => { if (innerWidth <= 900) setView("preview"); lightUp(uses); };
  return h("div.st-editor", { role: "group", "aria-label": `Change ${one.name}` },
    h("div.st-editor-head", {}, h("b", {}, one.name), h("span", {}, link("Reset", () => change(() => delete now().palette[id]), { disabled: before === one[mode()] }), tool(ICONS.close, "Close", () => { open = null; redraw(); }))),
    id === "accent" && mode() === "light" && h("div.st-presets", {}, h("span", {}, "Minimal’s own accents"), PRESETS.map(([name, hex]) => h("button.st-preset", { type: "button", "aria-label": name, title: name, "aria-pressed": String(before === hex), vars: { "--c": hex }, onclick: () => change(() => (now().palette[id] = hex)) }))),
    picker({ hex: before, was: JSON.parse(saved)[mode()].palette[id] ?? one[mode()], start: step, set: (hex) => { now().palette[id] = hex; dragged(id, hex); warn(); } }),
    notes,
    uses.length ? h("div.st-uses", {}, h("span", {}, "Used by ", uses.map((element, at) => [at ? ", " : "", link(element.name, () => openElement(element.id))])), link("Show on the page", showOnPage)) : h("p.ap-row-hint", {}, "Kaku draws this one where a post has no picture."),
    apart.map((element) => h("div.st-apart", {}, chip(sourceOf(element).hex), h("span", {}, `${element.name}: its own colour`), link("Follow again", () => change(() => delete now().own[element.id])))));
}
function paletteCard() {
  const shown = PALETTE.filter((one) => !one.more || showMore), count = changedColours();
  const grid = h("div.st-grid", {}, shown.map((one) => [swatchButton(one), one.id === open && editor(one)]));
  const reset = h("details.st-menu", {}, h("summary.btn2.st-small", {}, "Reset", icon(ICONS.down)), h("div.st-menu-list", {},
    h("button", { type: "button", disabled: !count, onclick: () => change(() => Object.assign(now(), { palette: {}, own: {} })) }, "Minimal’s original palette", h("small", {}, "Fonts and sizes stay")),
    h("button", { type: "button", onclick: () => change(() => (draft = { ...original(), siteMode: draft.siteMode })) }, "All of Minimal’s styles", h("small", {}, "Your posts, menus, home page and layouts stay"))));
  const toggleMore = () => { showMore = !showMore; if (!showMore && open && swatchOf(open).more) open = null; redraw(); };
  return card("Minimal’s colours", null,
    row("Colour mode", draft.siteMode === "auto" ? "Automatic follows each visitor’s setting" : null, segmented("Colour mode", draft.siteMode, [["light", "Light"], ["dark", "Dark"], ["auto", "Automatic"]], (value) => change(() => (draft.siteMode = value)))),
    h("div.st-palette", {},
      draft.siteMode === "auto" && h("div.st-editing", {}, h("span", {}, "You are changing"), segmented("Colours to change", editing, [["light", "Light colours"], ["dark", "Dark colours"]], (value) => { editing = value; redraw(); })),
      grid,
      h("div.st-under", {}, link(showMore ? "Fewer colours" : "More colours", toggleMore, { "aria-expanded": String(showMore) }), h("span.ap-row-hint", {}, count ? `${count} changed from the original` : "The theme’s original colours")),
      h("div.st-actions", {}, h("button.btn2.st-small", { type: "button", onclick: () => show(importPanel()) }, "Import palette"), h("button.btn2.st-small", { type: "button", onclick: () => show(copyPanel()) }, "Copy styles from…"), reset)));
}
const chooseFont = (slot) => (font) => change(() => (draft.fonts[slot] = font));
function fontRow(label, slot) {
  const font = draft.fonts[slot];
  return row(label, null, h("button.st-font", { type: "button", "aria-label": `${label}: ${font}. Change`, onclick: () => show(fontPanel(label, font, chooseFont(slot))) }, h("span", inFont(font), font), icon(ICONS.next)));
}
const fontsCard = () => card("Fonts", null, fontRow("Headings", "heading"), fontRow("Body text", "body"), row("Text size", null, segmented("Text size", draft.size, [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], (value) => change(() => (draft.size = value)))));

/* ---------- Advanced: one group open at a time ---------- */
function openElement(id) {
  if (panel) panel.leave();
  openGroup = elementOf(id).group;
  openItem = id;
  if (view === "preview") setView("controls");
  redraw();
  const node = $(`[data-element="${id}"]`);
  node.scrollIntoView({ block: "center", behavior: "smooth" });
  node.focus({ preventScroll: true });
}
function advancedCard() {
  return card("Advanced", "Change one part of the page on its own. Everything else keeps following the palette.", GROUPS.map((group) => {
    const isOpen = openGroup === group.name, changed = group.items.filter((item) => now().own[item.id] || draft.type[item.id]);
    const resetGroup = () => change(() => changed.forEach((item) => { delete now().own[item.id]; delete draft.type[item.id]; }));
    return h("div.st-group", {},
      h("button.st-group-head", { type: "button", "aria-expanded": String(isOpen), onclick: () => { openGroup = isOpen ? null : group.name; openItem = null; redraw(); } }, h("span", {}, group.name), changed.length ? h("span.st-count", {}, `${changed.length} changed`) : null, icon(isOpen ? ICONS.down : ICONS.next)),
      isOpen && h("div.st-items", {}, group.items.map((item) => elementRow(item)), changed.length ? link("Reset this group", resetGroup) : null));
  }));
}
function elementRow(element) {
  const source = sourceOf(element), isOpen = openItem === element.id;
  const press = () => { openItem = isOpen ? null : element.id; redraw(); if (!isOpen) lightUp([element]); $(`[data-element="${element.id}"]`)?.focus({ preventScroll: true }); };
  return h("div.st-item", {}, h("button.st-item-head", { type: "button", "aria-expanded": String(isOpen), "data-element": element.id, onclick: press }, h("span", {}, element.name), h("span.st-source", {}, h("span", {}, source.label), chip(source.hex))), isOpen && elementControls(element, source));
}
function elementControls(element, source) {
  const { id } = element, name = uid(), notes = h("div.st-notes"), warn = () => notes.replaceChildren(...warnings((one) => one.id === id));
  warn();
  const follow = (swatch) => change(() => { if (swatch === element.swatch && !element.follows) delete now().own[id]; else now().own[id] = { swatch }; });
  const own = (hex) => {
    now().own[id] = { hex };
    paint();
    const shown = $(`[data-element="${id}"] .st-source`);
    shown.firstChild.textContent = `Own colour ${hex}`;
    shown.lastChild.style.setProperty("--c", hex);
    warn();
    head();
  };
  return h("div.st-controls", {},
    h("fieldset.st-choices", {}, h("legend", {}, "Colour"),
      element.follows && h("label.st-choice", {}, h("input", { type: "radio", name, checked: Boolean(source.follows), onchange: () => change(() => delete now().own[id]) }), h("span", {}, `Same as ${elementOf(element.follows).name}`)),
      h("label.st-choice", {}, h("input", { type: "radio", name, checked: !source.own && !source.follows, onchange: () => follow(element.swatch) }), h("span", {}, "From the palette"), h("select.inp.ap-select", { "aria-label": "Palette colour", onchange: (event) => follow(event.target.value) }, PALETTE.map((one) => h("option", { value: one.id, selected: one.id === (source.swatch ?? element.swatch) }, one.id === element.swatch ? `${one.name} (theme default)` : one.name)))),
      h("label.st-choice", {}, h("input", { type: "radio", name, checked: source.own, onchange: () => change(() => (now().own[id] = { hex: source.hex })) }), h("span", {}, "Its own colour"))),
    source.own && picker({ hex: source.hex, was: source.hex, start: step, set: own }),
    notes,
    element.type && typeControls(element));
}
function typeControls(element) {
  const { id } = element, type = draft.type[id] ?? {}, [size, weight, line] = element.type, font = type.font ?? (element.font ? draft.fonts[element.font] : (element.family ?? "IBM Plex Sans"));
  const put = (key, value) => change(() => (draft.type[id] = { ...draft.type[id], [key]: value }));
  const undo = (key, label) => h("button.st-link", { type: "button", hidden: type[key] === undefined, "aria-label": `Reset ${label.toLowerCase()}`, onclick: () => change(() => { delete draft.type[id][key]; if (!Object.keys(draft.type[id]).length) delete draft.type[id]; }) }, "Reset");
  const number = (label, key, value, unit, low, high, by) => {
    const field = uid();
    return h("div.st-number", {}, h("label", { for: field }, label), h("span.st-field", {}, h("input.inp", { id: field, type: "number", min: low, max: high, step: by, value, onchange: (event) => put(key, within(Number(event.target.value) || value, low, high)) }), h("span", {}, unit)), undo(key, label));
  };
  const weights = [[400, "Regular"], [500, "Medium"], [600, "Semibold"], [700, "Bold"]].filter(([value]) => (font === "IBM Plex Sans" ? value < 700 : value === 400 || value === 700 || value === weight));
  return h("fieldset.st-choices", {}, h("legend", {}, "Text"),
    h("div.st-number", {}, h("span", {}, "Font"), h("button.st-font", { type: "button", "aria-label": `Font: ${font}. Change`, onclick: () => show(fontPanel(element.name, font, (picked) => put("font", picked))) }, h("span", inFont(font), font), icon(ICONS.next)), undo("font", "Font")),
    h("div.st-number", {}, h("span", {}, "Weight"), h("select.inp.ap-select", { "aria-label": "Weight", onchange: (event) => put("weight", Number(event.target.value)) }, weights.map(([value, text]) => h("option", { value, selected: value === (type.weight ?? weight) }, text))), undo("weight", "Weight")),
    number("Size", "size", type.size ?? size, "px", 12, 96, 1),
    number("Line height", "line", type.line ?? line, "×", 1, 2.2, 0.05),
    number("Letter spacing", "letter", type.letter ?? element.letter ?? 0, "em", -0.05, 0.3, 0.01),
    !["menu", "listTitle"].includes(id) && [number("Space above", "above", type.above ?? element.above ?? 0, "px", 0, 120, 2), number("Space below", "below", type.below ?? element.below ?? 0, "px", 0, 120, 2)],
    h("p.ap-row-hint", {}, "Sizes are for desktop screens. Phones keep the theme’s own proportions."));
}

/* ---------- Panels that take the place of the controls, so the page stays in view ---------- */
function show(next) {
  panel = next;
  if (view === "preview") setView("controls");
  redraw();
  scrollTo(0, 0);
  $("h2", panel.element)?.focus();
}
function closePanel() { panel = null; redraw(); }
const panelHead = (title, leave) => h("div.st-panel-head", {}, tool(ICONS.back, "Back to Style", leave), h("h2", { tabindex: -1 }, title));
/** Puts a panel's result into the draft as one Undo step. */
function keepAsOneStep(before, message) {
  const after = draft;
  draft = JSON.parse(before);
  step();
  draft = after;
  closePanel();
  toast(message);
}

function importPanel() {
  const before = JSON.stringify(draft), element = h("section.st-panel", { "aria-label": "Import palette" });
  let swatches = [], roles = {}, error = "", side = "after", typed = "", adjust = false, replaceOwn = false, picked = null;
  const ownCount = Object.keys(now().own).length;
  const apply = () => {
    draft = JSON.parse(before);
    if (side === "after") {
      for (const [role, id] of Object.entries(roles)) now().palette[role] = swatches.find((one) => one.id === id).hex;
      if (replaceOwn) now().own = {};
    }
    paint();
  };
  const leave = () => { draft = JSON.parse(before); closePanel(); };
  const read = (text) => {
    typed = text;
    const found = readLink(text);
    error = text.trim() ? (found.error ?? "") : "";
    if (found.colours) {
      swatches = found.colours.map((hex) => ({ id: uid(), hex }));
      draft = JSON.parse(before);
      roles = suggest(swatches);
      side = "after";
      picked = null;
    }
    render();
  };
  const usesOf = (id) => Object.keys(roles).filter((role) => roles[role] === id).map((role) => swatchOf(role).name);
  const strip = () => h("ol.st-strip", {}, swatches.map((one, at) => h("li", {}, h("button.st-strip-colour", { type: "button", "aria-label": `Colour ${at + 1}, ${one.hex}. ${usesOf(one.id).join(", ") || "Not used"}`, "aria-expanded": String(picked === one.id), vars: { "--c": one.hex }, onclick: () => { picked = picked === one.id ? null : one.id; render(); } }), h("span.st-code", {}, one.hex), h("span.ap-row-hint", {}, usesOf(one.id).join(", ") || "Not used"))));
  const swatchEditor = () => {
    const one = swatches.find((item) => item.id === picked);
    if (!one) return null;
    const at = swatches.indexOf(one), used = usesOf(one.id), move = (by) => { swatches.splice(at + by, 0, swatches.splice(at, 1)[0]); render(); };
    const recolour = (hex) => { one.hex = hex; apply(); const shown = $$(".st-strip-colour", element)[at]; shown.style.setProperty("--c", hex); shown.nextSibling.textContent = hex; };
    return h("div.st-editor", { role: "group", "aria-label": `Colour ${at + 1}` },
      h("div.st-editor-head", {}, h("b", {}, `Colour ${at + 1}`), h("span", {}, tool(ICONS.back, "Move left", () => move(-1), { disabled: !at }), tool(ICONS.next, "Move right", () => move(1), { disabled: at === swatches.length - 1 }), tool(ICONS.close, "Close", () => { picked = null; render(); }))),
      picker({ hex: one.hex, was: one.hex, set: recolour }),
      used.length ? h("p.ap-row-hint", {}, `Used for ${used.join(", ")}. To remove it, first give ${used.length > 1 ? "those" : "that"} another colour under Adjust colours.`) : link("Remove this colour", () => { swatches.splice(at, 1); picked = null; render(); }));
  };
  const mapping = () => h("div.ap-group.st-mapping", {}, ROLES.map((role) => {
    const chosen = swatches.find((one) => one.id === roles[role]);
    const put = (event) => { if (event.target.value) roles[role] = event.target.value; else delete roles[role]; side = "after"; render(); };
    return h("label.ap-row", {}, h("span.ap-row-text", {}, swatchOf(role).name), h("span.st-map", {}, chip(chosen?.hex ?? colourOf(role)), h("select.inp.ap-select", { onchange: put }, h("option", { value: "", selected: !chosen }, "Keep as it is"), swatches.map((one, at) => h("option", { value: one.id, selected: one === chosen }, `${at + 1}: ${one.hex}`)))));
  }));
  const verdict = () => {
    const hard = side === "after" ? hardToRead().filter(([one]) => sourceOf(one).swatch in roles || one.on in roles) : [];
    return hard.length ? h("div.st-warn", {}, icon(ICONS.warn), h("span", {}, h("b", {}, `Hard to read: ${hard.map(([one]) => one.name).slice(0, 2).join(", ")}. `), "Choose a colour further from the background, or keep that one as it is.")) : h("p.ap-row-hint", {}, "All text stays easy to read with these colours.");
  };
  function render() {
    apply();
    const hadFocus = document.activeElement?.id === "coolors", caret = document.activeElement?.selectionStart;
    const field = h("input.inp.st-wide", { id: "coolors", value: typed, placeholder: EXAMPLE, inputmode: "url", spellcheck: "false", autocomplete: "off", "aria-invalid": error ? "true" : null, "aria-describedby": "coolors-note", oninput: (event) => read(event.target.value) });
    const note = error || (swatches.length ? `${swatches.length} colours, in the link’s order. Click one to change it.` : "The colours are read from the link itself. Nothing is sent to Coolors.");
    const add = () => { const one = { id: uid(), hex: "#808080" }; swatches.push(one); picked = one.id; render(); };
    element.replaceChildren(panelHead("Import palette", leave),
      h("div.st-panel-body", {},
        h("label.st-label", { for: "coolors" }, "Paste a Coolors link"), field, h("p.ap-row-hint", { id: "coolors-note", role: "status", "data-bad": error ? "" : null }, note),
        swatches.length > 0 && [strip(), swatches.length < 20 && link("Add a colour", add), swatchEditor(),
          h("div.st-between", {}, h("b", {}, `Suggested for Minimal’s ${mode()} colours`), segmented("Compare", side, [["before", "Before"], ["after", "After"]], (value) => { side = value; render(); })),
          verdict(),
          h("button.st-link.st-adjust", { type: "button", "aria-expanded": String(adjust), onclick: () => { adjust = !adjust; render(); } }, "Adjust colours", icon(adjust ? ICONS.down : ICONS.next)), adjust && mapping(),
          ownCount > 0 && h("label.st-check", {}, h("input", { type: "checkbox", checked: replaceOwn, onchange: (event) => { replaceOwn = event.target.checked; render(); } }), h("span", {}, `Also replace the ${ownCount === 1 ? "colour" : `${ownCount} colours`} you set under Advanced`))]),
      h("div.st-panel-foot", {}, h("button.btn2.st-foot-preview", { type: "button", onclick: () => setView("preview") }, "Preview"), h("button.btn2", { type: "button", onclick: leave }, "Cancel"), h("button.btn", { type: "button", disabled: !swatches.length, onclick: () => { side = "after"; apply(); keepAsOneStep(before, "Palette in use here. Save changes to put it on your site."); } }, "Use palette")));
    if (hadFocus) {
      field.focus();
      field.setSelectionRange(caret, caret);
    }
    head();
  }
  render();
  return { element, leave, read };
}

/** Every font Kaku brings and the owner's own, each drawn in its own letters. */
function fontPanel(label, current, pick) {
  const element = h("section.st-panel", { "aria-label": `Font for ${label.toLowerCase()}` }), lists = h("div.st-fonts");
  const search = h("input.inp.st-wide", { type: "search", placeholder: "Search fonts", "aria-label": "Search fonts", oninput: () => fill() });
  const leave = closePanel;
  const choose = (font) => { current = font; pick(font); fill(); $('[aria-pressed="true"]', lists)?.focus({ preventScroll: true }); };
  const option = ([font, about, isDeviceFont]) => h("button.st-font-card", { type: "button", "aria-pressed": String(font === current), onclick: () => choose(font) }, h("span.st-font-sample", inFont(font), font), h("span.ap-row-hint", {}, isDeviceFont ? `${about}. Only on devices that have it` : about));
  const part = (title, fonts, wanted, extra) => { const found = fonts.filter(([font]) => font.toLowerCase().includes(wanted)); return found.length || (extra && !wanted) ? h("section", {}, h("h3", {}, title), found.map(option), !wanted && extra) : null; };
  const toUploads = () => { leave(); kept[0]?.scrollIntoView({ block: "center" }); };
  function fill() {
    const wanted = search.value.trim().toLowerCase();
    const parts = [part("Recommended for Minimal", FONTS.recommended, wanted), part("Your uploads", FONTS.yours, wanted, link("Upload a font", toUploads)), part("All Kaku fonts", FONTS.all, wanted)].filter(Boolean);
    lists.replaceChildren(...(parts.length ? parts : [h("p.ap-row-hint", {}, `No font matches “${search.value.trim()}”.`)]));
  }
  fill();
  element.append(panelHead(`Font for ${label.toLowerCase()}`, leave), h("div.st-panel-body", {}, search, lists), h("div.st-panel-foot", {}, h("button.btn2.st-foot-preview", { type: "button", onclick: () => setView("preview") }, "Preview"), h("button.btn2", { type: "button", onclick: leave }, "Done")));
  return { element, leave };
}

function copyPanel() {
  const before = JSON.stringify(draft), element = h("section.st-panel", { "aria-label": "Copy styles from another theme" }), want = { colours: true, type: false, spacing: false };
  let from = "Reference";
  const leave = () => { draft = JSON.parse(before); closePanel(); };
  const check = (key, name, hint) => h("label.st-check", {}, h("input", { type: "checkbox", checked: want[key], onchange: (event) => { want[key] = event.target.checked; render(); } }), h("span", {}, name, h("small", {}, hint)));
  function render() {
    const donor = DONORS[from], fonts = [...new Set(Object.values(donor.fonts))].join(" and ");
    draft = JSON.parse(before);
    if (want.colours) for (const one of ["light", "dark"]) if (donor[one]) draft[one] = { palette: { ...donor[one] }, own: {} };
    if (want.type) draft.fonts = { ...donor.fonts };
    paint();
    head();
    element.replaceChildren(panelHead("Copy styles from…", leave),
      h("div.st-panel-body", {}, h("label.st-label", { for: "donor" }, "Theme"),
        h("select.inp.st-wide", { id: "donor", onchange: (event) => { from = event.target.value; render(); } }, h("optgroup", { label: "Themes you have changed" }, h("option", { selected: from === "Reference" }, "Reference")), h("optgroup", { label: "Themes as they come" }, ["Night", "Arcana"].map((name) => h("option", { selected: from === name }, name)))),
        h("fieldset.st-choices", {}, h("legend", {}, "What to copy"), check("colours", "Colours", "The palette and what follows each colour"), check("type", "Typography", `${fonts}, with their sizes and weights`), check("spacing", "Spacing", "Space above and below titles, headings and paragraphs")),
        h("div.st-cannot", {}, h("b", {}, "What stays behind"), h("ul", {}, donor.misses.map((text) => h("li", {}, text)))),
        h("p.ap-row-hint", {}, `This copies once. Later changes here do not touch ${from}.`)),
      h("div.st-panel-foot", {}, h("button.btn2.st-foot-preview", { type: "button", onclick: () => setView("preview") }, "Preview"), h("button.btn2", { type: "button", onclick: leave }, "Cancel"), h("button.btn", { type: "button", disabled: !Object.values(want).some(Boolean), onclick: () => keepAsOneStep(before, `Styles copied from ${from}. Save changes to put them on your site.`) }, "Copy styles")));
  }
  render();
  return { element, leave };
}

/* ---------- Undo, Redo, state and Save ---------- */
const STAGES = { live: ["Live", "ok"], unsaved: ["Not saved", ""], saving: ["Saving…", "busy"], updating: ["Saved. Updating site…", "busy"], failed: ["Update failed.", "bad"] };
const SAVE_MS = 500, UPDATE_MS = 1300, TOAST_MS = 3500;
const undoButton = tool(ICONS.undo, "Undo", () => travel(done, undone)), redoButton = tool(ICONS.redo, "Redo", () => travel(undone, done));
const saveButton = h("button.btn", { type: "button", onclick: () => run("saving") }, "Save changes"), phoneSave = h("button.btn", { type: "button", onclick: () => run("saving") }, "Save changes");
const states = [h("span.st-state", { role: "status" }), h("span.st-state", { "aria-hidden": "true" })];
function head() {
  const shown = stage === "live" && dirty() ? "unsaved" : stage;
  undoButton.disabled = !done.length || Boolean(panel);
  redoButton.disabled = !undone.length || Boolean(panel);
  saveButton.disabled = phoneSave.disabled = !dirty() || stage === "saving" || Boolean(panel);
  for (const state of states) {
    if (state.dataset.shown === shown) continue;
    Object.assign(state.dataset, { shown, kind: STAGES[shown][1] });
    state.replaceChildren(h("span", {}, STAGES[shown][0]), ...(shown === "failed" ? [link("Retry", () => run("updating"))] : []));
  }
}
function run(from) {
  timers.forEach(clearTimeout);
  stage = from;
  head();
  const finish = () => { stage = mayFail ? "failed" : "live"; mayFail = false; head(); };
  timers = [from === "saving" ? setTimeout(() => { saved = JSON.stringify(draft); run("updating"); }, SAVE_MS) : setTimeout(finish, UPDATE_MS)];
}
function toast(text) {
  $(".toasts")?.remove();
  const host = h("div.toasts", { role: "status" }, h("div.toast", {}, text));
  document.body.append(host);
  setTimeout(() => host.remove(), TOAST_MS);
}

/* ---------- The preview beside the controls, or in their place on a phone ---------- */
const toggle = (text, press) => { const button = h("button.st-toggle", { type: "button", "aria-pressed": "false", onclick: () => button.setAttribute("aria-pressed", String(press())) }, text); return button; };
const compareButton = toggle("Show original", () => { comparing = !comparing; paint(); return comparing; }), pickButton = toggle("Click to edit", () => { picking = !picking; paint(); return picking; });
const side = h("aside.st-side", { "aria-label": "Preview" }, h("div.st-bar", {}, segmented("Preview width", "desktop", [["desktop", "Desktop"], ["phone", "Phone"]], (value) => { shell.dataset.width = value; fit(); }), h("span", {}, compareButton, pickButton)), shell, h("p.ap-note", {}, "Your own pages. Nobody else sees these changes until you save."));
const viewButton = h("button.btn2", { type: "button", onclick: () => setView(view === "controls" ? "preview" : "controls") }, "Preview");
const phoneBar = h("div.st-phone-bar", {}, states[1], viewButton, phoneSave);
function setView(next) {
  if (next === "preview") scrolled = scrollY;
  view = next;
  document.body.dataset.view = view;
  viewButton.textContent = view === "preview" ? "Back to controls" : "Preview";
  scrollTo(0, view === "controls" ? scrolled : 0);
  fit();
}
function redraw() {
  document.body.toggleAttribute("data-panel", Boolean(panel));
  main.replaceChildren(...(panel ? [panel.element] : [paletteCard(), fontsCard(), advancedCard(), ...kept]));
  paint();
  head();
}

/* ---------- Start ---------- */
document.head.append(h("style", {}, FACES));
kept.push(...$$(".ap-main > .ap-section").filter((one) => !["Colour", "Fonts"].includes($("h2", one).textContent)));
const columns = $(".ap-columns");
columns.className = "st-columns";
columns.replaceChildren(main, side);
$(".page-actions").replaceChildren(states[0], undoButton, redoButton, saveButton);
document.body.append(phoneBar);
document.body.dataset.view = "controls";
addEventListener("click", (event) => {
  if (event.target.closest("a")?.getAttribute("href")?.startsWith("/")) event.preventDefault();
  if (!event.target.closest(".st-menu")) $$(".st-menu[open]").forEach((menu) => menu.removeAttribute("open"));
}, true);
addEventListener("keydown", (event) => {
  const isTyping = event.target.matches("input:not([type=range]):not([type=radio]), textarea");
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !isTyping) {
    event.preventDefault();
    if (event.shiftKey) travel(undone, done); else travel(done, undone);
  }
  if (event.key !== "Escape") return;
  if (panel) panel.leave();
  else if (open) { const was = open; open = null; redraw(); $(`[data-swatch="${was}"]`)?.focus(); }
});
$(".rail-mode-now")?.addEventListener("click", () => (document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
redraw();
// The overview page opens parts of the mock through the address.
const STARTS = {
  accent: () => $('[data-swatch="accent"]').click(),
  import: () => { show(importPanel()); panel.read(EXAMPLE); },
  links: () => openElement("links"),
  title: () => openElement("title"),
  font: () => show(fontPanel("Headings", draft.fonts.heading, chooseFont("heading"))),
  copy: () => show(copyPanel()),
  preview: () => setView("preview"),
};
const start = STARTS[location.hash.slice(1)];
if (start) frame.addEventListener("load", start, { once: true });
