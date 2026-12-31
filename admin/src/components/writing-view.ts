// Both views use the very same controls. A sandboxed, script-free copy of the
// theme supplies the layout. It never receives editing privileges or an input listener.
import { h } from "../dom";
import { router } from "../router";
import { session } from "../session";
import { toast } from "./ui";

type Slot = { field: HTMLElement; anchor: HTMLElement; sample: HTMLElement };

function fit(field: HTMLTextAreaElement) {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
}

function fieldSlot(doc: Document, marker: string): HTMLElement | null {
  const nodes = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!node.textContent?.includes(marker) || !node.parentElement?.getClientRects().length) continue;
    const span = doc.createElement("span");
    span.style.display = "block";
    span.textContent = marker;
    node.parentElement.replaceChild(span, node);
    return span;
  }
  return null;
}

export class WritingView {
  readonly toggle = h("button", { type: "button", class: "ed-switch", onclick: () => void this.show(!this.site) }, "Edit in site");
  private readonly key = "kaku.writing.type." + (session.me?.id ?? "");
  private site = false;
  private resumeSite = false;
  private themeType = false;
  private frame?: HTMLIFrameElement;
  private observer?: ResizeObserver;
  private fonts?: CSSStyleSheet;
  private opened = 0;
  private tick = 0;
  private stopLoading?: () => void;

  constructor(private article: HTMLElement, private title: HTMLTextAreaElement, private subtitle: HTMLTextAreaElement,
    private body: HTMLElement, private id: string, private save: () => Promise<boolean>) {}

  start() {
    try { this.themeType = localStorage.getItem(this.key) === "site"; } catch { /* Private browsing. */ }
    const edit = new URL(location.href).searchParams.get("view") === "site";
    if (edit || this.themeType) void this.show(edit);
  }

  resume() {
    const site = this.resumeSite;
    this.resumeSite = false;
    if (site || this.themeType) void this.show(site);
  }

  typeChoice() {
    return { label: this.themeType ? "Use writing font" : "Use website typography", run: () => {
      this.themeType = !this.themeType;
      try { localStorage.setItem(this.key, this.themeType ? "site" : "writing"); } catch { /* Keep it in this tab. */ }
      void this.show(false);
    } };
  }

  private async show(site: boolean) {
    const open = ++this.opened;
    this.reset();
    if (!site && !this.themeType) return;
    this.toggle.disabled = true;
    this.toggle.textContent = "Loading…";
    try {
      if (site && !await this.save()) throw new Error("Save your changes before opening the site view.");
      if (open !== this.opened || !this.article.isConnected) return;
      const frame = h("iframe", { class: "ed-site-frame", title: "Website layout", sandbox: "allow-same-origin", tabindex: -1, "aria-hidden": "true" });
      this.frame = frame;
      const ready = new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          frame.onload = frame.onerror = null;
          this.stopLoading = undefined;
          if (error) reject(error);
          else resolve();
        };
        const timer = setTimeout(() => finish(new Error("The website took too long to load. Continue in the writing view.")), 15_000);
        this.stopLoading = () => finish();
        frame.onload = () => finish();
        frame.onerror = () => finish(new Error("Could not open the site view."));
      });
      frame.src = `${router.base}/preview/${encodeURIComponent(this.id)}?writing=1`;
      this.article.prepend(frame);
      await ready;
      if (open !== this.opened) return;
      const doc = frame.contentDocument;
      const articleBody = doc?.querySelector<HTMLElement>("[data-writing-body]");
      if (!doc || !articleBody) throw new Error("This layout has no editable article body. Continue in the writing view.");
      const title = fieldSlot(doc, "KakuTitleSlot");
      const subtitle = fieldSlot(doc, "KakuSubtitleSlot");
      const sample = articleBody.querySelector("p") ?? articleBody;
      const slots: Slot[] = [{ field: this.body, anchor: articleBody, sample }];
      if (title) slots.unshift({ field: this.title.parentElement!, anchor: title, sample: title });
      if (subtitle) slots.splice(1, 0, { field: this.subtitle, anchor: subtitle, sample: subtitle });
      this.copyFonts(doc);
      this.copyTextStyles(articleBody, site);
      if (!site) {
        this.applyType(slots, false);
        frame.remove();
        fit(this.title);
        fit(this.subtitle);
        return;
      }
      this.site = true;
      this.article.classList.add("ed-in-site");
      // A layout may omit a subtitle or hide the heading. Keep both editable.
      for (const field of [this.title.parentElement!, this.subtitle]) {
        if (slots.some((s) => s.field === field)) continue;
        const anchor = doc.createElement("div");
        articleBody.before(anchor);
        slots.splice(slots.length - 1, 0, { field, anchor, sample });
      }
      for (const { anchor } of slots) anchor.style.visibility = "hidden";
      this.applyType(slots, true);
      const layout = () => {
        if (open !== this.opened || !this.article.isConnected) return;
        for (const { field, anchor } of slots) {
          const rect = anchor.getBoundingClientRect();
          field.style.left = rect.left + "px";
          field.style.top = rect.top + "px";
          field.style.width = rect.width + "px";
          if (field === this.subtitle) fit(this.subtitle);
          else if (field !== this.body) fit(this.title);
          const height = field.offsetHeight + "px";
          if (anchor.style.height !== height) anchor.style.height = height;
        }
        const height = Math.ceil(doc.body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(doc.body).marginBottom)) + "px";
        if (frame.style.height !== height) frame.style.height = height;
      };
      this.observer = new ResizeObserver(() => {
        cancelAnimationFrame(this.tick);
        this.tick = requestAnimationFrame(layout);
      });
      for (const el of [doc.body, ...slots.flatMap((s) => [s.field, s.anchor])]) this.observer.observe(el);
      layout();
      void doc.fonts.ready.then(layout);
      void document.fonts.ready.then(layout);
    } catch (error) {
      if (open !== this.opened) return;
      this.reset();
      toast(error instanceof Error ? error.message : "Could not open the website layout.", "error");
    } finally {
      if (open === this.opened) {
        this.toggle.disabled = false;
        this.toggle.textContent = this.site ? "Writing view" : "Edit in site";
        this.toggle.setAttribute("aria-pressed", String(this.site));
      }
    }
  }

  private copyFonts(doc: Document) {
    const faces: string[] = [];
    for (const sheet of doc.styleSheets) {
      for (const rule of sheet.cssRules) if (rule.type === CSSRule.FONT_FACE_RULE) faces.push(rule.cssText);
    }
    this.fonts = new CSSStyleSheet();
    this.fonts.replaceSync(faces.join("\n"));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.fonts];
  }

  private copyTextStyles(article: HTMLElement, site: boolean) {
    const sheet = this.fonts!;
    for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6", "a", "blockquote"]) {
      const element = article.ownerDocument.createElement(tag);
      element.textContent = "Sample";
      if (tag === "a") element.setAttribute("href", "#");
      article.append(element);
      const sample = getComputedStyle(element);
      const index = sheet.insertRule(`.ed-article .ed-prose ${tag} {}`, sheet.cssRules.length);
      const rule = sheet.cssRules[index] as CSSStyleRule;
      rule.style.fontFamily = sample.fontFamily;
      if (site) {
        for (const prop of ["fontWeight", "fontSize", "fontStyle", "letterSpacing", "lineHeight", "color"] as const) rule.style[prop] = sample[prop];
      }
      element.remove();
    }
  }

  private applyType(slots: Slot[], site: boolean) {
    for (const { field, sample } of slots) {
      const style = getComputedStyle(sample);
      const target = field === this.body ? field.querySelector<HTMLElement>(".ed-prose")! : field === this.subtitle ? field : this.title;
      target.style.fontFamily = style.fontFamily;
      if (site) {
        for (const prop of ["color", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textAlign", "textTransform"] as const) target.style[prop] = style[prop];
      }
    }
  }

  private reset() {
    this.site = false;
    this.toggle.textContent = "Edit in site";
    this.toggle.disabled = false;
    this.toggle.setAttribute("aria-pressed", "false");
    this.observer?.disconnect();
    cancelAnimationFrame(this.tick);
    this.stopLoading?.();
    this.frame?.remove();
    this.frame = undefined;
    if (this.fonts) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== this.fonts);
    this.article.classList.remove("ed-in-site");
    for (const el of [this.body, this.title.parentElement!, this.title, this.subtitle, this.body.querySelector<HTMLElement>(".ed-prose")!]) {
      for (const prop of ["left", "top", "width", "font-family", "color", "font-size", "font-weight", "font-style", "letter-spacing", "line-height", "text-align", "text-transform"]) el.style.removeProperty(prop);
    }
    fit(this.title);
    fit(this.subtitle);
  }

  pause() { this.resumeSite ||= this.site; this.opened++; this.reset(); }
  dispose() { this.pause(); }
}
