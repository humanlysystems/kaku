// One writing surface. Read the site's article styles from a script-free, non-interactive
// sample. Only the editor owns the text, caret, history and autosave.
import { h } from "../dom";
import { router } from "../router";
import { toast } from "./ui";

export function fitHeight(field: HTMLTextAreaElement): void {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
}

function fieldSlot(doc: Document, marker: string): HTMLElement | null {
  const nodes = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (node.textContent?.includes(marker) && node.parentElement?.getClientRects().length) return node.parentElement;
  }
  return null;
}

const type = ["font-family", "font-size", "font-weight", "font-style", "letter-spacing", "line-height", "text-align", "text-transform", "color"];
const box = ["padding", "border", "border-left", "border-bottom", "border-radius", "background-color"];
const gap = ["margin-top", "margin-bottom"];

// Sample the same markup the public renderer uses. Never import theme selectors or
// positioning into admin. Toolbar placement, touch targets and focus stay independent.
function articleStyles(sheet: CSSStyleSheet, marker: HTMLElement): string {
  const doc = marker.ownerDocument;
  const apply = (selector: string, source: Element, properties: string[]) => {
    const computed = getComputedStyle(source);
    const i = sheet.insertRule(`.ed-article.ed-themed ${selector} {}`, sheet.cssRules.length);
    const style = (sheet.cssRules[i] as CSSStyleRule).style;
    for (const key of properties) style.setProperty(key, computed.getPropertyValue(key));
    return style;
  };
  const title = fieldSlot(doc, "KakuTitleSlot");
  const subtitle = fieldSlot(doc, "KakuSubtitleSlot");
  if (title) apply(".ed-title", title, type);
  if (subtitle) apply(".ed-subtitle", subtitle, type);
  const sample = doc.createElement("div");
  sample.innerHTML = `<p>Text</p><p><a href="#">Link</a> <code>Code</code></p>
    <h1>H</h1><h2>H</h2><h3>H</h3><h4>H</h4><h5>H</h5><h6>H</h6>
    <ul><li>Item</li></ul><ol><li>Item</li></ol><blockquote><p>Quote</p></blockquote>
    <pre><code>Code</code></pre><hr>
    <figure class="photo-block"><span class="shot"><img alt=""></span><figcaption>Caption</figcaption></figure>
    <div class="table-scroll"><table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table></div><p>Text</p>`;
  const samples = [...sample.children];
  const rules: [string, Element, string[]][] = [];
  const copy = (from: string, to: string, props: string[]) => rules.push([".ed-prose " + to, sample.querySelector(from)!, props]);
  for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote"]) {
    copy(tag, "> " + tag, [...type, ...gap, ...box]);
  }
  copy("p + p", "> p", [...type, ...gap]);
  copy("p", "> p:first-child", type);
  copy("blockquote p", "blockquote p", type);
  copy("li", "li", type);
  copy("a", "a", [...type, "text-decoration", "text-underline-offset"]);
  copy("p code", ":not(pre) > code", [...type, ...box]);
  copy("pre", "pre", [...type, ...box]);
  copy("pre code", "pre code", type);
  copy("pre", "> .ed-code", gap);
  copy("figcaption", ".ed-caption", type);
  copy("img", ".ed-figure img", ["border-radius", "object-fit"]);
  copy("figure", "> .ed-figure", gap);
  for (const tag of ["th", "td"]) copy(tag, tag, [...type, ...box]);
  const line = sample.querySelector("hr")!;
  marker.before(...samples);
  try {
    const prose = apply(".ed-prose", samples[1]!, type);
    for (const [selector, source, props] of rules) apply(selector, source, props);
    // The hit area is part of the surrounding whitespace, not an extra blank line.
    const hr = getComputedStyle(line);
    const wrapper = apply(".ed-prose div:has(> hr)", line, gap);
    wrapper.marginBlockStart = Math.max(0, parseFloat(hr.marginTop) - 16) + "px";
    wrapper.marginBlockEnd = Math.max(0, parseFloat(hr.marginBottom) - 16) + "px";
    if (parseFloat(hr.borderTopWidth) > 0) apply(".ed-prose div:not(.ProseMirror-selectednode) > hr", line, ["border-top"]);
    return prose.color;
  } finally {
    for (const el of samples) el.remove();
  }
}

function surface(element: Element): string {
  for (let el: Element | null = element; el; el = el.parentElement) {
    const colour = getComputedStyle(el).backgroundColor;
    if (colour !== "rgba(0, 0, 0, 0)" && colour !== "transparent") return colour;
  }
  return "white";
}

export class WritingView {
  private frame?: HTMLIFrameElement;
  private sheet?: CSSStyleSheet;
  private readonly sizes: ResizeObserver;
  private readonly scheme = window.matchMedia("(prefers-color-scheme: dark)");
  private tick = 0;
  private timeout = 0;

  constructor(private article: HTMLElement, private title: HTMLTextAreaElement, private subtitle: HTMLTextAreaElement, private id: string) {
    let width = 0;
    this.sizes = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width || width === entry.contentRect.width) return;
      width = entry.contentRect.width;
      this.refresh();
    });
    this.sizes.observe(article);
  }

  start() {
    const frame = h("iframe", { class: "ed-theme-sample", title: "Article styles", sandbox: "allow-same-origin", tabindex: -1, "aria-hidden": "true" });
    this.frame = frame;
    const unavailable = () => {
      if (frame !== this.frame) return;
      this.clearSample();
      toast("The theme could not load. You can keep writing.", "error");
    };
    this.timeout = window.setTimeout(unavailable, 15000);
    frame.onerror = unavailable;
    frame.onload = () => {
      if (frame !== this.frame) return;
      clearTimeout(this.timeout);
      const doc = frame.contentDocument;
      if (!doc?.querySelector("[data-writing-body]")) return unavailable();
      this.scheme.addEventListener("change", this.refresh);
      window.addEventListener("resize", this.refresh);
      this.refresh();
      void doc.fonts.ready.then(this.refresh);
    };
    frame.src = `${router.base}/preview/${encodeURIComponent(this.id)}?writing=1`;
    // Keep this one sample outside the changing panels. Returning from review or
    // revisions must not fetch the article and its styles again.
    document.body.append(frame);
  }

  refresh = () => {
    cancelAnimationFrame(this.tick);
    this.tick = requestAnimationFrame(() => {
      if (!this.article.isConnected) return;
      const doc = this.frame?.contentDocument;
      const marker = doc?.querySelector<HTMLElement>("[data-writing-body]");
      if (doc && marker) {
        const sheet = new CSSStyleSheet();
        for (const source of doc.styleSheets) {
          for (const rule of source.cssRules) {
            if (rule.type === CSSRule.FONT_FACE_RULE) sheet.insertRule(rule.cssText, sheet.cssRules.length);
          }
        }
        const ink = articleStyles(sheet, marker);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(item => item !== this.sheet), sheet];
        this.sheet = sheet;
        const width = marker.getBoundingClientRect().width || 652;
        this.article.style.setProperty("--ed-ink", ink);
        this.article.style.setProperty("--ed-column", width + "px");
        this.article.style.backgroundColor = surface(marker);
        this.article.classList.add("ed-themed");
        this.article.classList.toggle("ed-tight", this.article.clientWidth - width < 128);
        void document.fonts.ready.then(() => { if (this.sheet === sheet) this.fit(); });
      }
      this.fit();
    });
  };

  private fit() {
    fitHeight(this.title);
    fitHeight(this.subtitle);
  }

  private clearSample() {
    clearTimeout(this.timeout);
    cancelAnimationFrame(this.tick);
    window.removeEventListener("resize", this.refresh);
    this.scheme.removeEventListener("change", this.refresh);
    this.frame?.remove();
    this.frame = undefined;
    if (this.sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== this.sheet);
    this.sheet = undefined;
    this.article.classList.remove("ed-themed", "ed-tight");
    this.article.style.removeProperty("--ed-column");
    this.article.style.removeProperty("--ed-ink");
    this.article.style.removeProperty("background-color");
  }

  dispose() {
    this.sizes.disconnect();
    this.clearSample();
  }
}
