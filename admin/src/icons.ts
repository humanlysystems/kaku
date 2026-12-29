// Line icons from the mockups, 24 px grid, drawn with the current text colour.

import { s } from "./dom";

type Shape = ["path", string, boolean?] | ["circle", number, number, number, boolean?] | ["rect", number, number, number, number, number];

const ICONS = {
  dashboard: [["rect", 3.5, 3.5, 7, 7, 1.5], ["rect", 13.5, 3.5, 7, 7, 1.5], ["rect", 3.5, 13.5, 7, 7, 1.5], ["rect", 13.5, 13.5, 7, 7, 1.5]],
  posts: [["path", "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"]],
  notes: [["path", "M5 4h14v10l-6 6H5zM13 20v-6h6M8.5 8.5h7M8.5 12h4"]],
  pages: [["path", "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"]],
  media: [["rect", 3, 4.5, 18, 15, 2.5], ["circle", 8.5, 9.5, 1.6], ["path", "m3.5 17 5-5 4 4 3-3 5 5"]],
  projects: [["path", "M12 3 3.5 7.5 12 12l8.5-4.5zM3.5 12 12 16.5l8.5-4.5M3.5 16.5 12 21l8.5-4.5"]],
  messages: [["rect", 3, 5, 18, 14, 2.5], ["path", "m3.5 6.5 8.5 6 8.5-6"]],
  appearance: [
    ["path", "M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8h2.1a3.7 3.7 0 0 0 3.7-3.7C20.5 6.9 16.7 3.5 12 3.5Z"],
    ["circle", 7.8, 11.5, 1.1, true],
    ["circle", 10, 7.6, 1.1, true],
    ["circle", 14.4, 7.6, 1.1, true],
  ],
  integrations: [["path", "M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4"]],
  tools: [["path", "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"]],
  settings: [["path", "M4 7h10M18 7h2M4 17h4M12 17h8"], ["circle", 16, 7, 2], ["circle", 10, 17, 2]],
  users: [["circle", 12, 8.5, 3.8], ["path", "M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5"]],
  logout: [["path", "M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10 8l-4 4 4 4M6 12h10"]],
  light: [["path", "M12 4V2.5M12 21.5V20M4 12H2.5M21.5 12H20M6.3 6.3 5.2 5.2M18.8 18.8l-1.1-1.1M6.3 17.7l-1.1 1.1M18.8 5.2l-1.1 1.1"], ["circle", 12, 12, 4]],
  dark: [["path", "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"]],
  auto: [["circle", 12, 12, 8], ["path", "M12 4a8 8 0 0 1 0 16Z"]],
  /** `auto` with its dark half filled, as the rail draws it. */
  automatic: [["circle", 12, 12, 8], ["path", "M12 4a8 8 0 0 1 0 16Z", true]],
  site: [["rect", 3, 4.5, 18, 15, 2.5], ["path", "M3 9h18M6.3 6.8h.1M8.8 6.8h.1"]],
  plus: [["path", "M12 5v14M5 12h14"]],
  passkey: [["circle", 8, 8, 4], ["path", "M3 20c.8-3.3 2.6-5 5-5 1.2 0 2.3.4 3.2 1.2"], ["circle", 17, 13, 3], ["path", "M17 16v5l1.5-1.2M17 18.5h1.6"]],
  key: [["circle", 7.5, 15.5, 4], ["path", "m10.4 12.6 8.6-8.6M15.5 7.5l3 3M12.8 10.2l2 2"]],
  lock: [["rect", 5, 10.5, 14, 10, 2], ["path", "M8 10.5V8a4 4 0 0 1 8 0v2.5"]],
  search: [["circle", 11, 11, 6.5], ["path", "m16 16 4.5 4.5"]],
  back: [["path", "M15 5l-7 7 7 7"]],
  close: [["path", "M6 6l12 12M18 6 6 18"]],
  // Six dots in two columns: the usual sign for a drag handle.
  grip: [9, 15].flatMap((x) => [6, 12, 18].map((y): Shape => ["circle", x, y, 1.6, true])),
  check: [["path", "m5 12.5 4.5 4.5L19 7.5"]],
  more: [["circle", 5.5, 12, 1.3, true], ["circle", 12, 12, 1.3, true], ["circle", 18.5, 12, 1.3, true]],
  upload: [["path", "M12 16V4M7 9l5-5 5 5M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15"]],
  trash: [["path", "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"]],
  external: [["path", "M14 4h6v6M20 4l-9 9M18 14v5H5V6h5"]],
  info: [["path", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 7.6v.4"]],
  warning: [["path", "M12 4 2.5 20h19zM12 10v4.5M12 17.2v.3"]],
  alert: [["path", "M12 8v5M12 16.5v.5"], ["circle", 12, 12, 9]],
  clock: [["circle", 12, 12, 8], ["path", "M12 7.5V12l3 2"]],
  drag: [["circle", 9, 7, 1.2, true], ["circle", 15, 7, 1.2, true], ["circle", 9, 12, 1.2, true], ["circle", 15, 12, 1.2, true], ["circle", 9, 17, 1.2, true], ["circle", 15, 17, 1.2, true]],
  undo: [["path", "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"]],
  redo: [["path", "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"]],
  chevronDown: [["path", "m6 9 6 6 6-6"]],
  chevronRight: [["path", "m9 6 6 6-6 6"]],
  desktop: [["rect", 3, 4, 18, 12, 2], ["path", "M8 20h8M12 16v4"]],
  phone: [["rect", 7, 3, 10, 18, 2], ["path", "M11 18h2"]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

/** An icon as an inline SVG; hidden from screen readers, so the control around it needs a label. */
export function icon(name: IconName, size = 18, strokeWidth = 1.7): SVGElement {
  const shapes = (ICONS[name] as Shape[]).map((shape) => {
    if (shape[0] === "path") return s("path", { d: shape[1], ...(shape[2] ? { fill: "currentColor" } : {}) });
    if (shape[0] === "rect") return s("rect", { x: shape[1], y: shape[2], width: shape[3], height: shape[4], rx: shape[5] });
    return s("circle", { cx: shape[1], cy: shape[2], r: shape[3], ...(shape[4] ? { fill: "currentColor", stroke: "none" } : {}) });
  });
  return s("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": strokeWidth, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "icon" }, ...shapes);
}
