// Line icons the editor mockups use that the shared set does not have, drawn the same way.

import { s } from "../dom";

const PATHS = {
  link: ["M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"],
  image: ["M5.5 4.5h13a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V7a2.5 2.5 0 0 1 2.5-2.5Z", "M10.1 9.5a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0Z", "m3.5 17 5-5 4 4 3-3 5 5"],
  upload: ["M12 16V4M7 9l5-5 5 5M4 20h16"],
  video: ["M5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5Z", "m10 9.5 4.5 2.5-4.5 2.5z"],
  code: ["m8 7-5 5 5 5M16 7l5 5-5 5"],
  plus: ["M12 4v16M4 12h16"],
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
