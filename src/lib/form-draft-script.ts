// The script on pages with the comment or contact form. A refused form sends the visitor back to the
// page with only an error code, never their text (src/forms/common.ts), so the browser keeps the text
// itself: written to sessionStorage as the form is sent, put back when the page opens again, and
// dropped once the page says the form went through. A copy older than 10 minutes is
// deleted, not put back: by then someone else may be using the browser. It also sends a form once when its
// button is pressed twice. Without the script the form still works.

/** The parts of the browser the script touches, named so a test can stand in for them. */
export interface DraftField {
  name: string;
  type: string;
  value: string;
  checked?: boolean;
}

export interface DraftForm {
  id: string;
  elements: Iterable<DraftField>;
  addEventListener(type: "submit", listener: (event: { preventDefault(): void }) => void): void;
}

export interface DraftPage {
  addEventListener(type: "pageshow", listener: () => void): void;
  document: { querySelectorAll(selector: string): Iterable<DraftForm> };
  location: { pathname: string; hash: string };
  sessionStorage: { readonly length: number; key(index: number): string | null; getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
}

/**
 * FORM_DRAFT_SCRIPT sends this function's own source to the browser, so it uses no import and no name
 * from outside itself. The success fragments match noticeIds in src/render/comments.ts.
 */
export function runFormDraftScript(page: DraftPage): void {
  const fields = ["name", "email", "body", "parent_id"];
  const wentThrough = ["#comment-sent", "#comment-waiting", "#message-sent"].includes(page.location.hash);
  const keepMs = 10 * 60_000;
  // After this long without an answer the visitor may press the button again.
  const answerMs = 60_000;
  const read = (key: string): { at: number; fields: Record<string, string> } | null => {
    try {
      const copy = JSON.parse(page.sessionStorage.getItem(key) ?? "null") as { at: number; fields: Record<string, string> } | null;
      return copy && Date.now() - copy.at < keepMs ? copy : null;
    } catch {
      return null;
    }
  };
  try {
    // Copies from other pages too: a page whose form has closed since does not load this script.
    const keys = Array.from({ length: page.sessionStorage.length }, (_, index) => page.sessionStorage.key(index) ?? "");
    for (const key of keys) if (key.startsWith("kaku-draft:") && !read(key)) page.sessionStorage.removeItem(key);
  } catch {
    // Storage is refused: there is nothing to delete.
  }
  for (const form of page.document.querySelectorAll("#comment-form, #contact-form")) {
    const key = `kaku-draft:${form.id}:${page.location.pathname}`;
    const kept = () => [...form.elements].filter((field) => fields.includes(field.name));
    try {
      const draft = read(key)?.fields;
      page.sessionStorage.removeItem(key);
      if (draft && !wentThrough) {
        for (const field of kept()) {
          if (field.type === "radio") field.checked = field.value === (draft[field.name] ?? "");
          // The browser may have put the text back itself, and the visitor may have typed since.
          else if (!field.value) field.value = draft[field.name] ?? "";
        }
      }
    } catch {
      // Storage is refused or holds something unreadable: the form stays as the page drew it.
    }
    let sentAt = 0;
    form.addEventListener("submit", (event) => {
      if (Date.now() - sentAt < answerMs) return event.preventDefault();
      sentAt = Date.now();
      try {
        const sent = kept().filter((field) => field.type !== "radio" || field.checked);
        page.sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), fields: Object.fromEntries(sent.map((field) => [field.name, field.value])) }));
      } catch {
        // Storage is refused: the form is sent as usual, without a copy to put back.
      }
    });
    // Back can show this page as it was left, with the form sent: it can be sent anew.
    page.addEventListener("pageshow", () => (sentAt = 0));
  }
}

/** The file the browser loads. `__name` stands in for the helper the Worker's bundler wraps inner functions in. */
export const FORM_DRAFT_SCRIPT = `(() => {
const __name = (value) => value;
(${runFormDraftScript.toString()})(window);
})();
`;
