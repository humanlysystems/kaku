// Write with AI (EditorAI mockup): a button at the bottom right of the editor opens a panel on the
// right half of the window, where the author asks for a draft, a title or an excerpt. Nothing goes
// into the entry until they choose Use this, Use as title or Use as excerpt, and the chat is not
// saved. The editor shows none of this unless GET /ai/status says a model is set up.

import { api, ApiError } from "../api";
import { h, uid } from "../dom";
import { editorIcon } from "./editor-icons";
import { button, errorMessage, toast } from "./ui";

type WriteMode = "draft" | "excerpt" | "title";

export interface AiStatus {
  configured: boolean;
  provider: string | null;
  providerLabel?: string | null;
  model: string | null;
}

export interface WriteWithAiHooks {
  entryId: string;
  /** The model's name for the panel's pill, such as "Workers AI". */
  providerLabel: string;
  /** Saves the working copy first, since the server reads the entry's title and text from storage. */
  saveFirst: () => Promise<boolean>;
  useText: (text: string) => void;
  useAsTitle: (text: string) => void;
  useAsExcerpt: (text: string) => void;
  /** Called when the panel opens or closes, so the editor can make room for it. */
  onToggle: (open: boolean) => void;
}

const PROMPT_MAX = 2000;

/** What the author asks for, read from their words: a title, an excerpt, or else a draft. */
export function modeFor(prompt: string): WriteMode {
  if (/\b(title|headline|heading)s?\b/i.test(prompt)) return "title";
  if (/\b(excerpt|summary|summari[sz]e|one[- ]line|description|blurb)\b/i.test(prompt)) return "excerpt";
  return "draft";
}

/** The buttons under a reply, as the mockup shows them for each kind of request. */
const ACTIONS: Record<WriteMode, ("useTitle" | "useThis" | "useExcerpt" | "copy" | "again")[]> = {
  draft: ["useThis", "copy", "again"],
  excerpt: ["useTitle", "useThis", "useExcerpt", "copy"],
  title: ["useTitle", "copy"],
};

const ACTION_LABEL = { useTitle: "Use as title", useThis: "Use this", useExcerpt: "Use as excerpt", copy: "Copy", again: "Try again" } as const;

export class WriteWithAi {
  readonly launcher: HTMLButtonElement;
  readonly panel: HTMLElement;
  private readonly log: HTMLElement;
  private readonly field: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private asking = false;

  constructor(private readonly hooks: WriteWithAiHooks) {
    this.launcher = h("button", { type: "button", class: "ai-launcher", "aria-expanded": "false", onclick: () => this.open() }, editorIcon("sparkle", 18, 1.9), "Write with AI");
    const titleId = uid("ai");
    const fieldId = uid("ai");
    this.log = h("div", { class: "ai-log", role: "log", "aria-live": "polite", "aria-label": "Conversation" });
    this.field = h("textarea", { id: fieldId, class: "ai-field", rows: 2, placeholder: "Ask for a draft, a title or an excerpt", maxlength: PROMPT_MAX });
    this.send = h("button", { type: "submit", class: ["btn", "ai-send"] }, "Send");
    this.field.addEventListener("keydown", (event) => {
      // Enter sends, as in a chat; Shift+Enter starts a new line.
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      this.ask(this.field.value);
    });
    const form = h(
      "form",
      { class: "ai-form", onsubmit: (event: SubmitEvent) => (event.preventDefault(), this.ask(this.field.value)) },
      h("label", { class: "ai-ask", for: fieldId }, h("span", { class: "vh" }, "Ask for a draft, a title or an excerpt"), this.field, this.send),
      h("p", { class: "ai-note" }, "Nothing goes into the post until you choose Use this, Use as excerpt or Use as title. It writes plainly: no em dashes, no emoji, no flourishes. The chat is not saved."),
    );
    this.panel = h(
      "aside",
      { class: "ai-panel", role: "dialog", "aria-modal": "false", "aria-labelledby": titleId, hidden: true },
      h(
        "header",
        { class: "ai-head" },
        h("div", { class: "ai-head-title" }, editorIcon("sparkle", 18, 1.9), h("h2", { id: titleId }, "Write with AI"), h("span", { class: ["pill", "pill-muted", "ai-pill"] }, hooks.providerLabel)),
        h("button", { type: "button", class: "ai-close", "aria-label": "Close Write with AI", onclick: () => this.close() }, "×"),
      ),
      this.log,
      form,
    );
    // Escape closes the panel; the editor's own Escape handling skips events handled here.
    this.panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      this.close();
    });
  }

  get isOpen(): boolean {
    return !this.panel.hidden;
  }

  get hasQuestion(): boolean {
    return this.field.value.trim() !== "";
  }

  open(): void {
    this.panel.hidden = false;
    this.launcher.hidden = true;
    this.launcher.setAttribute("aria-expanded", "true");
    this.hooks.onToggle(true);
    this.field.focus();
  }

  /** Closes the panel and returns focus to the button; true when it was open. */
  close(): boolean {
    if (!this.isOpen) return false;
    this.panel.hidden = true;
    this.launcher.hidden = false;
    this.launcher.setAttribute("aria-expanded", "false");
    this.hooks.onToggle(false);
    this.launcher.focus();
    return true;
  }

  private ask(raw: string): void {
    const prompt = raw.trim();
    if (!prompt || this.asking) return;
    this.field.value = "";
    this.log.append(h("div", { class: "ai-mine" }, prompt));
    void this.answer(prompt);
  }

  private async answer(prompt: string): Promise<void> {
    const mode = modeFor(prompt);
    const pending = h("div", { class: ["ai-reply", "ai-pending"] }, h("div", { class: "ai-bubble" }, "Writing…"));
    this.setAsking(true);
    this.log.append(pending);
    this.scrollToEnd();
    try {
      if (!(await this.hooks.saveFirst())) throw new ApiError(0, { error: "not_saved", message: "Your latest changes are not saved yet, so nothing was sent. Try again." });
      const { text } = await api.post<{ text: string }>("/ai/write", { entryId: this.hooks.entryId, prompt, mode });
      pending.replaceWith(this.reply(text, mode, prompt));
    } catch (error) {
      pending.replaceWith(h("div", { class: "ai-reply" }, h("div", { class: ["ai-bubble", "ai-error"] }, errorMessage(error))));
    } finally {
      this.setAsking(false);
      this.scrollToEnd();
    }
  }

  private setAsking(asking: boolean): void {
    this.asking = asking;
    this.send.disabled = asking;
    this.log.setAttribute("aria-busy", String(asking));
  }

  private scrollToEnd(): void {
    this.log.scrollTop = this.log.scrollHeight;
  }

  private reply(text: string, mode: WriteMode, prompt: string): HTMLElement {
    const paragraphs = text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
    const run: Record<(typeof ACTIONS)[WriteMode][number], () => void> = {
      useThis: () => (this.hooks.useText(text), toast("Added to the post.")),
      useTitle: () => (this.hooks.useAsTitle(text.split("\n")[0]!.trim()), toast("Title changed.")),
      useExcerpt: () => (this.hooks.useAsExcerpt(text.trim()), toast("Excerpt changed.")),
      copy: () =>
        void navigator.clipboard.writeText(text).then(
          () => toast("Copied."),
          () => toast("The text could not be copied.", "error"),
        ),
      again: () => {
        if (this.asking) return;
        this.log.append(h("div", { class: "ai-mine" }, prompt));
        void this.answer(prompt);
      },
    };
    return h(
      "div",
      { class: "ai-reply" },
      h("div", { class: ["ai-bubble", "ai-text"] }, paragraphs.map((part) => h("p", {}, part))),
      h("div", { class: "ai-actions" }, ACTIONS[mode].map((action, index) => button(ACTION_LABEL[action], run[action], { kind: index === 0 ? "btn" : "btn2", extraClass: "ai-action" }))),
    );
  }
}
