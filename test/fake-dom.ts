// A small stand-in for the browser's document, enough for the admin's element builder (admin/src/dom.ts)
// and the components the tests draw. The Workers runtime the tests run in has no DOM, and the project
// takes no DOM library, so this covers only what those components touch: elements, text, attributes,
// classes, children, events and simple selectors (".class", "tag", "[attr]", "tag.class" and lists of them).

type Listener = (event: FakeEvent) => void;

export class FakeEvent {
  defaultPrevented = false;
  target: FakeNode | null = null;
  constructor(
    readonly type: string,
    init: Record<string, unknown> = {},
  ) {
    Object.assign(this, init);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

export class FakeNode {
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  constructor(readonly nodeType: number) {}

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
  }

  replaceWith(...nodes: FakeNode[]): void {
    const parent = this.parentNode;
    if (!parent) return;
    const at = parent.childNodes.indexOf(this);
    this.remove();
    for (const node of nodes) node.remove();
    parent.childNodes.splice(at, 0, ...nodes);
    for (const node of nodes) node.parentNode = parent;
  }
}

class FakeText extends FakeNode {
  constructor(private readonly text: string) {
    super(3);
  }
  override get textContent(): string {
    return this.text;
  }
}

class FakeClassList {
  constructor(private readonly element: FakeElement) {}
  private get names(): string[] {
    return (this.element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  }
  private set names(next: string[]) {
    this.element.setAttribute("class", [...new Set(next)].join(" "));
  }
  contains = (name: string): boolean => this.names.includes(name);
  add = (...names: string[]): void => void (this.names = [...this.names, ...names]);
  remove = (...names: string[]): void => void (this.names = this.names.filter((name) => !names.includes(name)));
  toggle = (name: string, force?: boolean): boolean => {
    const on = force ?? !this.contains(name);
    if (on) this.add(name);
    else this.remove(name);
    return on;
  };
}

export class FakeElement extends FakeNode {
  readonly attributes = new Map<string, string>();
  readonly classList = new FakeClassList(this);
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = { setProperty: (name, value) => void (this.style[name] = value) };
  private readonly listeners = new Map<string, Listener[]>();
  private ownValue: string | null = null;
  checked = false;
  disabled = false;
  focused = false;
  /** A plain value here: a test sets it to false for an element that has left the page. */
  isConnected = true;

  constructor(readonly tagName: string) {
    super(1);
  }

  /**
   * An element's value. A select that was never set reads as the browser does: its option marked
   * selected, else its first option.
   */
  get value(): string {
    if (this.ownValue !== null || this.tagName !== "select") return this.ownValue ?? "";
    const options = this.querySelectorAll("option");
    return (options.find((option) => option.hasAttribute("selected")) ?? options[0])?.value ?? "";
  }
  set value(next: string) {
    // As in a browser, a select set to a value none of its options has reads as empty.
    const wanted = String(next);
    const options = this.tagName === "select" ? this.querySelectorAll("option") : [];
    this.ownValue = options.length && !options.some((option) => option.value === wanted) ? "" : wanted;
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((child): child is FakeElement => child instanceof FakeElement);
  }

  /** Reflects the hidden attribute, as the browser's property does. */
  get hidden(): boolean {
    return this.hasAttribute("hidden");
  }
  set hidden(value: boolean) {
    if (value) this.setAttribute("hidden", "");
    else this.removeAttribute("hidden");
  }

  get className(): string {
    return this.getAttribute("class") ?? "";
  }
  set className(value: string) {
    this.setAttribute("class", value);
  }

  override set textContent(value: string) {
    this.replaceChildren(new FakeText(value));
  }
  override get textContent(): string {
    return super.textContent;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild<T extends FakeNode>(child: T): T {
    child.remove();
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  /** Moves `child` in front of `before`, or to the end when `before` is null, as the browser does. */
  insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
    child.remove();
    const at = before ? this.childNodes.indexOf(before) : -1;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child);
    child.parentNode = this;
    return child;
  }
  /** Text may be given as a plain string, as in the browser. */
  append(...children: (FakeNode | string)[]): void {
    for (const child of children) this.appendChild(typeof child === "string" ? new FakeText(child) : child);
  }
  replaceChildren(...children: (FakeNode | string)[]): void {
    for (const child of [...this.childNodes]) child.remove();
    this.append(...children);
  }
  contains(node: FakeNode | null): boolean {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((one) => one !== listener));
  }
  dispatchEvent(event: FakeEvent): boolean {
    // A real Event (the admin dispatches some) has a read-only target, which stays null here.
    if (event.target == null && event instanceof FakeEvent) event.target = this;
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return !event.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent("click"));
  }
  focus(): void {
    this.focused = true;
  }
  after(...nodes: FakeNode[]): void {
    const at = this.parentNode?.childNodes.indexOf(this) ?? -1;
    for (const node of nodes.reverse()) this.parentNode?.insertBefore(node, this.parentNode.childNodes[at + 1] ?? null);
  }
  showPopover(): void {}
  /** The browser sends the event after the closing code; nothing the tests draw depends on that. */
  hidePopover(): void {
    this.dispatchEvent(new FakeEvent("toggle", { newState: "closed" }));
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 100, height: 100 };
  }

  private matches(selector: string): boolean {
    if (selector.includes(",")) return selector.split(",").some((one) => this.matches(one.trim()));
    const attribute = /^([\w-]*)\[([\w-]+)\]$/.exec(selector);
    if (attribute) return (!attribute[1] || this.tagName === attribute[1]) && this.hasAttribute(attribute[2]!);
    const [tag, ...classes] = selector.split(".");
    return (!tag || this.tagName === tag) && classes.every((name) => this.classList.contains(name));
  }
  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (element: FakeElement) => {
      for (const child of element.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  closest(selector: string): FakeElement | null {
    return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null);
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** Puts a fake `document` on globalThis for as long as a test file needs it. */
export function installFakeDocument(): { body: FakeElement } {
  const body = new FakeElement("body");
  const documentElement = new FakeElement("html");
  documentElement.appendChild(body);
  (globalThis as Record<string, unknown>).document = {
    body,
    documentElement,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_namespace: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(text),
    // Listeners on the document go to its root element, which is where dispatched events end up.
    addEventListener: (type: string, listener: Listener) => documentElement.addEventListener(type, listener),
    removeEventListener: (type: string, listener: Listener) => documentElement.removeEventListener(type, listener),
  };
  return { body };
}
