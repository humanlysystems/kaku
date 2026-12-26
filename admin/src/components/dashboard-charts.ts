// The dashboard's charts (Dashboard mockup), drawn as SVG with the dataviz rules: thin marks, a 2 px
// surface gap between stacked parts, rounded data ends, recessive grid, and a hover tooltip. Colour
// comes from classes (ser-1 … ser-4, ser-accent) so the strict CSP needs no inline styles, and each
// chart names what it shows in its aria-label; "Published each month" also has a table view.

import { h, s } from "../dom";

/** A series' colour: the four categorical slots in fixed order, or the accent for messages. */
export type Tone = 1 | 2 | 3 | 4 | "accent";
export interface Series {
  name: string;
  tone: Tone;
  values: number[];
}

const toneClass = (tone: Tone): string => `ser-${tone}`;
export const swatch = (tone: Tone): HTMLElement => h("i", { class: ["dash-swatch", toneClass(tone)], "aria-hidden": "true" });

/** The top of the axis: the next 1, 2 or 5 step above the largest value, so gridlines land on round numbers. */
export function niceMax(largest: number, lines = 4): number {
  if (largest <= lines) return lines;
  const raw = largest / lines;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw)!;
  return step * lines;
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

/** A small trend line for a tile, with no axis: the number beside it carries the value. */
export function sparkLine(values: number[], tone: Tone): SVGElement {
  const top = Math.max(1, ...values);
  const step = values.length > 1 ? 92 / (values.length - 1) : 0;
  const points = values.map((value, index) => `${(2 + index * step).toFixed(1)},${(32 - (value / top) * 26).toFixed(1)}`).join(" ");
  return s("svg", { width: 96, height: 36, viewBox: "0 0 96 36", class: "dash-spark", "aria-hidden": "true" }, s("polyline", { points, class: ["dash-line", toneClass(tone)].join(" ") }));
}

/** Small bars for a tile; the newest bar is drawn darker, as "now". */
export function sparkBars(values: number[]): SVGElement {
  const shown = values.slice(-12);
  const top = Math.max(1, ...shown);
  const width = 96 / shown.length;
  const bar = Math.max(2, width - 4);
  return s(
    "svg",
    { width: 96, height: 36, viewBox: "0 0 96 36", class: "dash-spark", "aria-hidden": "true" },
    ...shown.map((value, index) => {
      const height = Math.max(2, (value / top) * 34);
      return s("rect", { x: (index * width + (width - bar) / 2).toFixed(1), y: (36 - height).toFixed(1), width: bar.toFixed(1), height: height.toFixed(1), rx: Math.min(2, bar / 2), class: index === shown.length - 1 ? "dash-spark-now" : "dash-spark-bar" });
    }),
  );
}

/** The tooltip every chart shares: a title line and one row per series. */
function tooltip(host: HTMLElement): { show: (x: number, y: number, title: string, rows: [Tone, string, string][]) => void; hide: () => void } {
  const tip = h("div", { class: "dash-tip", role: "presentation" });
  host.append(tip);
  return {
    show(x, y, title, rows) {
      tip.replaceChildren(h("div", { class: "dash-tip-title" }, title), ...rows.map(([tone, label, value]) => h("div", { class: "dash-tip-row" }, h("span", {}, swatch(tone), label), h("b", {}, value))));
      tip.classList.add("dash-tip-on");
      const box = host.getBoundingClientRect();
      tip.style.left = `${Math.max(0, Math.min(x * box.width + 14, box.width - tip.offsetWidth))}px`;
      tip.style.top = `${Math.max(0, y * box.height - tip.offsetHeight - 8)}px`;
    },
    hide: () => tip.classList.remove("dash-tip-on"),
  };
}

interface Frame {
  width: number;
  height: number;
  left: number;
  bottom: number;
  top: number;
}

/** Gridlines and their numbers on the left; returns the y of a value. */
function grid(svg: SVGElement, frame: Frame, max: number): (value: number) => number {
  const y = (value: number) => frame.height - frame.bottom - (value / max) * (frame.height - frame.bottom - frame.top);
  for (let line = 0; line <= 4; line += 1) {
    const value = (max / 4) * line;
    svg.append(s("line", { x1: frame.left, x2: frame.width, y1: y(value), y2: y(value), class: "dash-grid" }), text(frame.left - 8, y(value) + 4, compact(value), "end"));
  }
  return y;
}

const text = (x: number, y: number, content: string, anchor: "start" | "middle" | "end"): SVGElement => {
  const label = s("text", { x: x.toFixed(1), y: y.toFixed(1), "text-anchor": anchor, class: "dash-axis" });
  label.textContent = content;
  return label;
};

/** 1200 → "1.2K": axis numbers stay short. */
export const compact = (value: number): string => (value >= 1_000_000 ? `${+(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${+(value / 1000).toFixed(1)}K` : String(Math.round(value)));

/** Which bucket labels to print under a chart: all of 12, every fifth of 30. */
const labelled = (count: number, index: number): boolean => count <= 12 || index % 5 === 0 || index === count - 1;

/** Bars stacked by series, one column per bucket, with the tooltip on the whole column. */
export function stackedBars(labels: string[], series: Series[], tipTitle: (index: number, total: number) => string, ariaLabel: string): HTMLElement {
  const host = h("div", { class: "dash-chart" });
  const frame: Frame = { width: 640, height: 240, left: 28, bottom: 22, top: 6 };
  const totals = labels.map((_, index) => sum(series.map((one) => one.values[index] ?? 0)));
  const svg = s("svg", { viewBox: `0 0 ${frame.width} ${frame.height}`, role: "img", "aria-label": ariaLabel });
  const y = grid(svg, frame, niceMax(Math.max(...totals, 0)));
  const slot = (frame.width - frame.left) / labels.length;
  const bar = Math.min(22, slot - 8);
  const tip = tooltip(host);
  labels.forEach((label, index) => {
    const centre = frame.left + slot * index + slot / 2;
    const column = s("g", { class: "dash-col" }, s("rect", { x: centre - slot / 2 + 2, y: frame.top, width: slot - 4, height: frame.height - frame.bottom - frame.top, rx: 6, class: "dash-hit" }));
    const parts = series.map((one) => one.values[index] ?? 0);
    const topPart = parts.reduce((top, value, part) => (value > 0 ? part : top), -1);
    let below = 0;
    series.forEach((one, part) => {
      const value = parts[part]!;
      if (!value) return;
      const base = y(below);
      below += value;
      column.append(segment(centre - bar / 2, bar, y(below), base, part === topPart, one.tone));
    });
    if (labelled(labels.length, index)) svg.append(text(centre, frame.height - 6, label, "middle"));
    column.addEventListener("pointerenter", () => tip.show(centre / frame.width, y(totals[index]!) / frame.height, tipTitle(index, totals[index]!), series.map((one) => [one.tone, one.name, String(one.values[index] ?? 0)])));
    column.addEventListener("pointerleave", tip.hide);
    svg.append(column);
  });
  host.prepend(svg);
  return host;
}

/** One stacked part: a 2 px surface gap below it, and a rounded end only on the top part. */
function segment(x: number, width: number, top: number, base: number, roundTop: boolean, tone: Tone): SVGElement {
  const height = Math.max(base - top - 2, 1);
  if (!roundTop || height < 5) return s("rect", { x, y: top + 1, width, height, class: ["dash-fill", toneClass(tone)].join(" ") });
  const radius = Math.min(4, width / 2);
  const d = `M${x},${base - 1} V${top + radius} Q${x},${top} ${x + radius},${top} H${x + width - radius} Q${x + width},${top} ${x + width},${top + radius} V${base - 1} Z`;
  return s("path", { d, class: ["dash-fill", toneClass(tone)].join(" ") });
}

/** The same numbers as stackedBars, as a table: the chart's text alternative. */
export function seriesTable(caption: string, labels: string[], series: Series[]): HTMLElement {
  return h(
    "div",
    { class: "panel-scroll" },
    h(
      "table",
      { class: ["tbl", "dash-table"] },
      h("caption", { class: "vh" }, caption),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Month"), series.map((one) => h("th", { scope: "col", class: "end" }, one.name)), h("th", { scope: "col", class: "end" }, "Total"))),
      h("tbody", {}, labels.map((label, index) => h("tr", {}, h("th", { scope: "row" }, label), series.map((one) => h("td", { class: "end" }, String(one.values[index] ?? 0))), h("td", { class: "end" }, String(sum(series.map((one) => one.values[index] ?? 0))))))),
    ),
  );
}

/** Lines over the buckets, the newest point marked, with a crosshair tooltip per bucket. */
export function lineChart(labels: string[], series: Series[], tipTitle: (index: number) => string, ariaLabel: string): HTMLElement {
  const host = h("div", { class: "dash-chart" });
  const frame: Frame = { width: 640, height: 190, left: 28, bottom: 22, top: 6 };
  const svg = s("svg", { viewBox: `0 0 ${frame.width} ${frame.height}`, role: "img", "aria-label": ariaLabel });
  const y = grid(svg, frame, niceMax(Math.max(0, ...series.flatMap((one) => one.values))));
  const step = labels.length > 1 ? (frame.width - frame.left - 20) / (labels.length - 1) : 0;
  const x = (index: number) => frame.left + 10 + index * step;
  labels.forEach((label, index) => labelled(labels.length, index) && svg.append(text(x(index), frame.height - 6, label, "middle")));
  const cross = s("line", { y1: frame.top, y2: frame.height - frame.bottom, class: "dash-cross" });
  svg.append(cross);
  for (const one of series) {
    svg.append(s("polyline", { points: one.values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" "), class: ["dash-line", toneClass(one.tone)].join(" ") }));
    const last = one.values.length - 1;
    if (last >= 0) svg.append(s("circle", { cx: x(last), cy: y(one.values[last]!), r: 4, class: ["dash-dot", toneClass(one.tone)].join(" ") }));
  }
  const tip = tooltip(host);
  labels.forEach((_, index) => {
    const hit = s("rect", { x: x(index) - step / 2, y: frame.top, width: Math.max(step, 8), height: frame.height - frame.bottom - frame.top, class: "dash-hit-line" });
    hit.addEventListener("pointerenter", () => {
      cross.setAttribute("x1", String(x(index)));
      cross.setAttribute("x2", String(x(index)));
      cross.classList.add("dash-cross-on");
      tip.show(x(index) / frame.width, y(Math.max(...series.map((one) => one.values[index] ?? 0))) / frame.height, tipTitle(index), series.map((one) => [one.tone, one.name, String(one.values[index] ?? 0)]));
    });
    hit.addEventListener("pointerleave", () => {
      cross.classList.remove("dash-cross-on");
      tip.hide();
    });
    svg.append(hit);
  });
  host.prepend(svg);
  return host;
}

/**
 * A half-circle fan: one blade per kind, equal angles, length on a square-root scale so a handful of
 * pages stays visible beside a hundred notes. The total sits at the hinge, each count at its blade.
 */
export function fanChart(items: { name: string; tone: Tone; value: number }[], total: number): HTMLElement {
  const host = h("div", { class: ["dash-chart", "dash-fan"] });
  const [width, height, cx, cy, inner, outer, gap] = [320, 190, 160, 178, 26, 140, 3];
  const largest = Math.max(1, ...items.map((item) => item.value));
  const point = (radius: number, angle: number) => [cx + radius * Math.cos(angle), cy - radius * Math.sin(angle)] as const;
  const svg = s("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `Entries on the site by kind: ${items.map((item) => `${item.name.toLowerCase()} ${item.value}`).join(", ")}` });
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    const radius = inner + (outer - inner) * Math.sqrt(fraction);
    const [x1, y1] = point(radius, Math.PI);
    const [x2, y2] = point(radius, 0);
    svg.append(s("path", { d: `M${x1},${y1} A${radius},${radius} 0 0 1 ${x2},${y2}`, class: "dash-grid" }));
  }
  const tip = tooltip(host);
  const step = Math.PI / Math.max(1, items.length);
  items.forEach((item, index) => {
    const from = Math.PI - index * step - gap / outer;
    const to = Math.PI - (index + 1) * step + gap / outer;
    const radius = item.value ? inner + (outer - inner) * Math.sqrt(item.value / largest) : inner + 2;
    const [ax, ay] = point(inner, from);
    const [bx, by] = point(radius, from);
    const [ex, ey] = point(radius, to);
    const [dx, dy] = point(inner, to);
    const blade = s("path", { d: `M${ax},${ay} L${bx},${by} A${radius},${radius} 0 0 1 ${ex},${ey} L${dx},${dy} A${inner},${inner} 0 0 0 ${ax},${ay} Z`, class: ["dash-fill", "dash-blade", toneClass(item.tone)].join(" ") });
    const [lx, ly] = point(radius + 12, (from + to) / 2);
    const count = text(lx, ly + 4, String(item.value), "middle");
    count.classList.add("dash-fan-count");
    blade.addEventListener("pointerenter", () => tip.show(lx / width, ly / height, item.name, [[item.tone, "On the site", String(item.value)]]));
    blade.addEventListener("pointerleave", tip.hide);
    svg.append(blade, count);
  });
  const hinge = text(cx, cy - 2, String(total), "middle");
  hinge.classList.add("dash-fan-total");
  svg.append(hinge);
  host.prepend(svg);
  return host;
}

/** The SEO score as a half gauge; its colour follows the score, its number is the text. */
export function gauge(score: number): SVGElement {
  const arc = "M20 105 A80 80 0 0 1 180 105";
  const level = score >= 80 ? "good" : score >= 50 ? "warn" : "bad";
  const value = s("text", { x: 100, y: 92, "text-anchor": "middle", class: "dash-gauge-value" });
  value.textContent = String(score);
  const out = s("text", { x: 100, y: 112, "text-anchor": "middle", class: "dash-gauge-out" });
  out.textContent = "out of 100";
  return s("svg", { viewBox: "0 0 200 120", width: 220, class: "dash-gauge", role: "img", "aria-label": `SEO score ${score} out of 100` }, s("path", { d: arc, class: "dash-gauge-track" }), s("path", { d: arc, pathLength: 100, "stroke-dasharray": `${score} 100`, class: `dash-gauge-arc dash-gauge-${level}` }), value, out);
}

/** A thin bar for a share of something; decoration, as the text beside it says the same. */
export function meter(fraction: number, extraClass?: string): HTMLElement {
  const fill = h("i");
  fill.style.width = `${Math.max(0, Math.min(100, fraction * 100))}%`;
  return h("span", { class: ["dash-meter", extraClass], "aria-hidden": "true" }, fill);
}
