// Line icons the editor mockups use that the shared set does not have, drawn the same way.

import { s } from "../dom";

const PATHS = {
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
  image: ["M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V7a2.5 2.5 0 0 1 2.5-2.5Z", "M10.1 9.5a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0Z", "m3.5 17 5-5 4 4 3-3 5 5"],
  upload: ["M12 16V4M7 9l5-5 5 5M4 20h16"],
  video: ["M5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5Z", "m10 9.5 4.5 2.5-4.5 2.5z"],
  code: ["m8 7-5 5 5 5M16 7l5 5-5 5"],
  table: ["M3 4h18v16H3zM3 9h18M3 14h18M12 4v16"],
  divider: ["M3 12h18"],
  plus: ["M12 4v16M4 12h16"],
  // Gallery (EditorPlusMenu and EditorGallery mockups): the insert button and the three layouts.
  gallery: ["M4.8 3.5h4.4a1.8 1.8 0 0 1 1.8 1.8v4.4a1.8 1.8 0 0 1-1.8 1.8h-4.4a1.8 1.8 0 0 1-1.8-1.8v-4.4a1.8 1.8 0 0 1 1.8-1.8Z", "M14.8 3.5h4.4a1.8 1.8 0 0 1 1.8 1.8v4.4a1.8 1.8 0 0 1-1.8 1.8h-4.4a1.8 1.8 0 0 1-1.8-1.8v-4.4a1.8 1.8 0 0 1 1.8-1.8Z", "M4.8 13.5h4.4a1.8 1.8 0 0 1 1.8 1.8v3.4a1.8 1.8 0 0 1-1.8 1.8h-4.4a1.8 1.8 0 0 1-1.8-1.8v-3.4a1.8 1.8 0 0 1 1.8-1.8Z", "M14.8 13.5h4.4a1.8 1.8 0 0 1 1.8 1.8v3.4a1.8 1.8 0 0 1-1.8 1.8h-4.4a1.8 1.8 0 0 1-1.8-1.8v-3.4a1.8 1.8 0 0 1 1.8-1.8Z"],
  layoutGrid: ["M4.5 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z", "M14.5 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z", "M4.5 13.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z", "M14.5 13.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z"],
  layoutColumns: ["M4.5 3.5h5a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z", "M14.5 3.5h5a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"],
  layoutFeature: ["M4.5 3.5h7a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z", "M16 3.5h3.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-3.5a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z", "M16 13h3.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-3.5a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z"],
  trash: ["M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"],
  close: ["M6 6l12 12M18 6 6 18"],
  // Six dots drawn as round line ends, so the grip shares the editor's stroke style.
  grip: ["M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"],
  support: ["M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z", "M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M7 3.5c0 1 1 1.3 1 2.3M11 3.5c0 1 1 1.3 1 2.3"],
  sparkle: ["M12 3.5 13.8 9l5.7 1.8-5.7 1.9L12 18.5l-1.8-5.8L4.5 10.8 10.2 9z", "M18.5 3.5v3M17 5h3"],
} as const;

export type EditorIconName = keyof typeof PATHS;

/** An editor icon; hidden from screen readers, so its button carries the label. */
export function editorIcon(name: EditorIconName, size = 17, strokeWidth = 1.8): SVGElement {
  return s(
    "svg",
    { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": strokeWidth, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "icon" },
    ...PATHS[name].map((d) => s("path", { d })),
  );
}

/** Three filled dots for More options, as drawn in the editor's top bar. */
export function moreDots(): SVGElement {
  const dot = (cx: number) => s("circle", { cx, cy: 12, r: 1.7 });
  return s("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": "true", class: "icon" }, dot(5), dot(12), dot(19));
}
