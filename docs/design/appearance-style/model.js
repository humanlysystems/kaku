// The Style mock's data: Minimal's colours, the elements that use them, the draft with Undo, and colour sums.
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get("mode") ?? "light";

/** h("div.class", { attributes }, ...children) */
function h(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag || "div");
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "vars") for (const [name, to] of Object.entries(value)) node.style.setProperty(name, to);
    else if (["checked", "selected", "value", "disabled", "hidden"].includes(key)) node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(9).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}
let ids = 0;
const uid = () => `m${++ids}`;
const icon = (path) => {
  const box = h("span.st-icon", { "aria-hidden": "true" });
  box.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return box;
};
const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  warn: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
};

const PALETTE = [
  { id: "page", name: "Page background", light: "#FFFFFF", dark: "#121214" },
  { id: "text", name: "Main text", light: "#1D1D1F", dark: "#F2F2F4" },
  { id: "muted", name: "Muted text", light: "#6E6E73", dark: "#A1A1A6" },
  { id: "accent", name: "Accent", light: "#C2410C", dark: "#FB923C" },
  { id: "button", name: "Buttons", light: "#1D1D1F", dark: "#F2F2F4" },
  { id: "buttonText", name: "Button text", light: "#FFFFFF", dark: "#121214" },
  { id: "line", name: "Lines", light: "#E5E5EA", dark: "#2C2C2E" },
  { id: "second", name: "Second text", light: "#48484A", dark: "#C7C7CC", more: true },
  { id: "field", name: "Form fields", light: "#FFFFFF", dark: "#1E1E21", more: true },
  { id: "slot", name: "Picture frames", light: "#EEF0F2", dark: "#1E1E21", more: true },
  { id: "mark", name: "Search highlight", light: "#FFF0B3", dark: "#5C4A00", more: true },
];
const VARS = { page: "--bg", text: "--text", muted: "--muted", accent: "--accent-text", button: "--invert-bg", buttonText: "--invert-text", line: "--line", second: "--secondary", field: "--field-bg", slot: "--slot", mark: "--mark" };
const PRESETS = [["Orange", "#C2410C"], ["Blue", "#1D4ED8"], ["Green", "#1F6B37"], ["Ink", "#1D1D1F"]];
const swatchOf = (id) => PALETTE.find((one) => one.id === id);

// `on` names the colour behind a text. `type` is the size in px, weight and line height Minimal draws it with.
const GROUPS = [
  { name: "Backgrounds", items: [
    { id: "body", name: "Page", swatch: "page", css: ["body", "background-color"] },
    { id: "header", name: "Header", swatch: "page", css: [".site-header", "background-color"] },
    { id: "footer", name: "Footer", swatch: "page", css: [".site-footer", "background-color"] },
    { id: "fields", name: "Form fields", swatch: "field", css: [".search-field, input, textarea", "background-color"] },
    { id: "rules", name: "Lines between rows", swatch: "line", css: [".site-footer, .project-rows > li, .post-nav", "border-color"] },
  ] },
  { name: "Site name and menu", items: [
    { id: "siteMark", name: "Site mark", swatch: "text", css: [".site-mark", "color"], on: "page" },
    { id: "tagline", name: "Tagline", swatch: "muted", css: [".intro-tagline", "color"], on: "page", type: [16, 400, 1.5] },
    { id: "menu", name: "Menu", swatch: "muted", css: [".menu-desktop > ul", "color"], on: "page", type: [14, 400, 1.5] },
    { id: "current", name: "Current page in the menu", swatch: "text", css: [".menu-desktop a[aria-current]", "color"], on: "page" },
    { id: "menuHover", name: "Menu, pointed at", swatch: "muted", css: [".menu-desktop a:hover", "color"], on: "page", follows: "menu" },
  ] },
  { name: "Titles and headings", items: [
    { id: "title", name: "Post and page titles", swatch: "text", css: [".entry-title", "color"], on: "page", type: [40, 700, 1.15], font: "heading" },
    { id: "listTitle", name: "Titles in lists", swatch: "text", css: [".dated-row a, .card-title, .list-title", "color"], on: "page", type: [15, 400, 1.5] },
    { id: "subheads", name: "Subheadings, H2 and H3", swatch: "text", css: [".prose :is(h2,h3)", "color"], on: "page", type: [26, 600, 1.25] },
    { id: "h2", name: "Subheadings, H2 only", swatch: "text", css: [".prose h2", "color"], on: "page", type: [22, 600, 1.3], follows: "subheads" },
    { id: "h3", name: "Subheadings, H3 only", swatch: "text", css: [".prose h3", "color"], on: "page", type: [18, 600, 1.3], follows: "subheads" },
    { id: "standfirst", name: "Standfirst", swatch: "second", css: [".standfirst", "color"], on: "page", type: [21, 400, 1.5], font: "body" },
  ] },
  { name: "Reading", items: [
    { id: "paragraphs", name: "Paragraphs and lists", swatch: "text", css: [".prose > p, .prose > ul, .prose > ol", "color"], on: "page", type: [19, 400, 1.65], font: "body" },
    { id: "quotes", name: "Quotations", swatch: "text", css: [".prose blockquote", "color"], on: "page", type: [21, 400, 1.5], font: "body" },
    { id: "dates", name: "Dates, captions, author line", swatch: "muted", css: [".post-meta, .byline, time, figcaption, .dated-row time", "color"], on: "page" },
    { id: "captions", name: "Captions", swatch: "muted", css: [".prose figcaption", "color"], on: "page", type: [13, 400, 1.5], follows: "dates" },
    { id: "code", name: "Code", swatch: "text", css: [".prose code", "color"], on: "slot", type: [17, 400, 1.7] },
  ] },
  { name: "Links", items: [
    { id: "links", name: "Links in text", swatch: "accent", css: [".prose a", "color"], on: "page" },
    { id: "visited", name: "Links already visited", swatch: "accent", css: [".prose a:visited", "color"], on: "page", follows: "links" },
    { id: "linkHover", name: "Links in text, pointed at", swatch: "accent", css: [".prose a:hover", "color"], on: "page", follows: "links" },
    { id: "allLinks", name: "“All posts” links", swatch: "accent", css: [".more-link", "color"], on: "page" },
    { id: "focus", name: "Keyboard focus outline", swatch: "text", css: ["a:focus-visible, button:focus-visible, summary:focus-visible", "outline-color"] },
  ] },
  { name: "Buttons and forms", items: [
    { id: "fill", name: "Button", swatch: "button", css: [".search-form button, .kaku-form button, .newsletter button", "background-color"] },
    { id: "fillHover", name: "Button, pointed at", swatch: "button", css: [".search-form button:hover, .kaku-form button:hover, .newsletter button:hover", "background-color"], follows: "fill" },
    { id: "label", name: "Button text", swatch: "buttonText", css: [".search-form button, .kaku-form button, .newsletter button", "color"], on: "button" },
    { id: "fieldLabel", name: "Form field labels", swatch: "text", css: [".form-field", "color"], on: "page" },
    { id: "fieldText", name: "Text typed in fields", swatch: "text", css: [".form-field input, .form-field textarea, .search-field input", "color"], on: "field" },
    { id: "fieldFocus", name: "Outline of the field in use", swatch: "text", css: [".form-field input:focus-visible, .form-field textarea:focus-visible", "outline-color"] },
  ] },
  { name: "Theme details", items: [
    { id: "bar", name: "Bar beside quotations", swatch: "accent", css: [".prose blockquote", "border-left-color"] },
    { id: "tags", name: "Tags", swatch: "second", css: [".tags a", "color"], on: "page" },
    { id: "found", name: "Search highlight", swatch: "mark", css: ["mark", "background-color"] },
  ] },
];
const ELEMENTS = GROUPS.flatMap((group) => group.items.map((item) => ({ ...item, group: group.name })));
const elementOf = (id) => ELEMENTS.find((one) => one.id === id);

/* The draft, with Undo and Redo. */
const original = () => ({ siteMode: "auto", light: { palette: {}, own: {} }, dark: { palette: {}, own: {} }, fonts: { heading: "Charter", body: "Charter" }, size: "medium", type: {} });
let draft = original(), saved = JSON.stringify(draft), editing = "light", undone = [], done = [];
const mode = () => (draft.siteMode === "auto" ? editing : draft.siteMode);
const now = () => draft[mode()];
const colourOf = (id) => now().palette[id] ?? swatchOf(id)[mode()];
/** An element's colour: its own, the swatch it was given, or the swatch the theme gives it. */
function sourceOf(element) {
  const own = now().own[element.id];
  if (own?.hex) return { hex: own.hex, label: `Own colour ${own.hex}`, own: true };
  if (!own && element.follows) {
    const followed = elementOf(element.follows);
    return { ...sourceOf(followed), own: false, follows: followed.id, label: `Same as ${followed.name}` };
  }
  const swatch = own?.swatch ?? element.swatch;
  return { hex: colourOf(swatch), swatch, label: swatchOf(swatch).name };
}
const dirty = () => JSON.stringify(draft) !== saved;
const UNDO_STEPS = 60;
/** Starts one Undo step. A drag calls it once, when it begins. */
function step() {
  done.push(JSON.stringify(draft));
  if (done.length > UNDO_STEPS) done.shift();
  undone = [];
}

/* Colour sums. */
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const toHex = (parts) => `#${parts.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
function light(hex) {
  const [r, g, b] = rgb(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [high, low] = [light(a), light(b)].sort((p, q) => q - p);
  return (high + 0.05) / (low + 0.05);
}
function hsv(hex) {
  const [r, g, b] = rgb(hex).map((v) => v / 255), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let hue = 0;
  if (d && max === r) hue = ((g - b) / d + 6) % 6;
  else if (d && max === g) hue = (b - r) / d + 2;
  else if (d) hue = (r - g) / d + 4;
  return [hue * 60, max ? d / max : 0, max];
}
function fromHsv(hue, s, v) {
  const part = (n) => { const k = (n + hue / 60) % 6; return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))); };
  return toHex([part(5), part(3), part(1)]);
}
const mix = (hex, to, share) => toHex(rgb(hex).map((v, at) => v + (rgb(to)[at] - v) * share));
const SMALL_TEXT = 4.5;
/** The nearest shade of `hex` that reads as small text on `ground`. The hue stays; a darker shade gets stronger, so it does not turn muddy. */
function readable(hex, ground) {
  const [hue, s, v] = hsv(hex), isDarker = light(ground) > 0.18;
  for (let share = 0; share <= 1; share += 0.02) {
    const tried = isDarker ? fromHsv(hue, s && Math.min(1, s + share), v * (1 - share)) : mix(hex, "#FFFFFF", share);
    if (contrast(tried, ground) >= SMALL_TEXT) return tried;
  }
  return isDarker ? "#000000" : "#FFFFFF";
}
/** Texts the draft makes hard to read, as [element, ratio, the colour behind it]. */
const hardToRead = () => ELEMENTS.filter((one) => one.on && !sourceOf(one).follows).map((one) => [one, contrast(sourceOf(one).hex, colourOf(one.on)), colourOf(one.on)]).filter(([, ratio]) => ratio < SMALL_TEXT);

/* A Coolors address, read here. Nothing is fetched. */
const EXAMPLE = "https://coolors.co/606c38-283618-fefae0-dda15e-bc6c25";
function readLink(text) {
  const typed = text.trim();
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return { error: "That is not a web address. Copy the link from the address bar on Coolors." };
  }
  if (url.protocol !== "https:" || !["coolors.co", "www.coolors.co"].includes(url.hostname) || url.port || url.username) return { error: "Only links to coolors.co work here." };
  const path = url.pathname.replace(/\/$/, "").match(/^\/(?:palette\/)?([0-9a-f]{6}(?:-[0-9a-f]{6}){0,19})$/i);
  return path ? { colours: path[1].split("-").map((hex) => `#${hex.toUpperCase()}`) } : { error: "This Coolors link has no colours in it. Open a palette there first, then copy its link." };
}
const ROLES = ["page", "text", "muted", "accent", "button", "buttonText", "line", "mark"];
/** Which imported colour suits which part, by how light it is and how well it reads. Parts with no good match keep theirs. */
function suggest(swatches) {
  const byLight = [...swatches].sort((a, b) => light(b.hex) - light(a.hex)), strength = (one) => hsv(one.hex)[1], strongest = (list) => list.sort((a, b) => strength(b) - strength(a))[0];
  const page = mode() === "dark" ? byLight.at(-1) : byLight[0], usable = mode() === "dark" ? light(page.hex) < 0.12 : light(page.hex) > 0.6, ground = usable ? page.hex : colourOf("page");
  const text = [...byLight].sort((a, b) => contrast(b.hex, ground) - contrast(a.hex, ground)).find((one) => contrast(one.hex, ground) >= 7), ink = text?.hex ?? colourOf("text");
  const accent = strongest(swatches.filter((one) => one !== text && one !== page && contrast(one.hex, ground) >= SMALL_TEXT));
  const mark = strongest(swatches.filter((one) => one !== page && one !== text && one !== accent && contrast(one.hex, ink) >= SMALL_TEXT));
  return { ...(usable && { page: page.id }), ...(text && { text: text.id, button: text.id }), ...(text && usable && { buttonText: page.id }), ...(accent && { accent: accent.id }), ...(mark && { mark: mark.id }) };
}

const DONORS = {
  Reference: {
    light: { page: "#FBFBFA", text: "#1B1F24", muted: "#5B636C", accent: "#0B63CE", button: "#1B1F24", buttonText: "#FBFBFA", line: "#DDE1E6" },
    dark: { page: "#0F1419", text: "#E6EAEE", muted: "#98A2AD", accent: "#6CB2FF", button: "#E6EAEE", buttonText: "#0F1419", line: "#2A323B" },
    fonts: { heading: "Source Serif 4", body: "Source Serif 4" },
    misses: ["Its code colours: Minimal draws code in Main text"],
  },
  Night: {
    dark: { page: "#0E1220", text: "#F1F2F6", muted: "#A3A9BC", accent: "#F97362", button: "#F97362", buttonText: "#0E1220", line: "#262C42" },
    fonts: { heading: "Playfair Display", body: "IBM Plex Sans" },
    misses: ["Light colours: Night is dark only, so Minimal keeps its light palette", "Its card background: Minimal has no cards here"],
  },
  Arcana: {
    light: { page: "#F4ECD8", text: "#2A2118", muted: "#6B5B45", accent: "#7A2E1D", line: "#D9CBAA" },
    fonts: { heading: "EB Garamond", body: "EB Garamond" },
    misses: ["Dark colours: Arcana has one palette", "Its table colour: Minimal has no table around the page"],
  },
};
