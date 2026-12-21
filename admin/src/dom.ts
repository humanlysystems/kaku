// A small element builder. Text always goes in as text nodes and attributes through setAttribute,
// so nothing a user typed is ever parsed as HTML. Styling is by class only: the admin's CSP allows
// no inline style attributes.

export type Child = Node | string | number | false | null | undefined | Child[];

export type Attributes = {
  class?: string | false | null | undefined | (string | false | null | undefined)[];
  dataset?: Record<string, string>;
  [name: `on${string}`]: ((event: never) => void) | undefined;
  [name: string]: unknown;
};

function setAttributes(element: Element, attributes: Attributes): void {
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "class") {
      const names = Array.isArray(value) ? value.filter(Boolean).join(" ") : String(value);
      if (names) element.setAttribute("class", names);
    } else if (name === "dataset") {
      for (const [key, data] of Object.entries(value as Record<string, string>)) (element as HTMLElement).dataset[key] = data;
    } else if (name.startsWith("on") && typeof value === "function") {
      element.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    } else if (name === "value" && "value" in element) {
      (element as HTMLInputElement).value = String(value);
    } else if (name === "checked" && "checked" in element) {
      (element as HTMLInputElement).checked = Boolean(value);
    } else {
      element.setAttribute(name, value === true ? "" : String(value));
    }
  }
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
}

/** Creates an HTML element: h("button", { class: "button", onclick }, "Save"). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  setAttributes(element, attributes);
  append(element, children);
  return element;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Creates an SVG element. */
export function s(tag: string, attributes: Record<string, string | number> = {}, ...children: SVGElement[]): SVGElement {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  for (const child of children) element.appendChild(child);
  return element;
}

/** Replaces everything inside a container. */
export function replace(container: Element, ...children: Child[]): void {
  container.replaceChildren();
  append(container, children);
}

let idCounter = 0;
/** A unique id for label and aria wiring. */
export const uid = (prefix = "k"): string => `${prefix}-${++idCounter}`;
