// The script on pages with the comment or contact form. A refused form sends the visitor back to the
// page with only an error code, never their text (src/forms/common.ts), so the browser keeps the text
// itself: written to sessionStorage as the form is sent, put back when the page opens again, and
// dropped once the page says the form went through. Without the script the form still works.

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
  addEventListener(type: "submit", listener: () => void): void;
}

export interface DraftPage {
  document: { querySelectorAll(selector: string): Iterable<DraftForm> };
  location: { pathname: string; hash: string };
  sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
}

/**
 * FORM_DRAFT_SCRIPT sends this function's own source to the browser, so it uses no import and no name
 * from outside itself. The success fragments match noticeIds in src/render/comments.ts.
 */
export function runFormDraftScript(page: DraftPage): void {
  const fields = ["name", "email", "body", "parent_id"];
  const wentThrough = ["#comment-sent", "#comment-waiting", "#message-sent"].includes(page.location.hash);
  for (const form of page.document.querySelectorAll("#comment-form, #contact-form")) {
    const key = `kaku-draft:${form.id}:${page.location.pathname}`;
    const kept = () => [...form.elements].filter((field) => fields.includes(field.name));
    try {
      const draft = JSON.parse(page.sessionStorage.getItem(key) ?? "null") as Record<string, string> | null;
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
    form.addEventListener("submit", () => {
      try {
        const sent = kept().filter((field) => field.type !== "radio" || field.checked);
        page.sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(sent.map((field) => [field.name, field.value]))));
      } catch {
        // Storage is refused: the form is sent as usual, without a copy to put back.
      }
    });
  }
}

/** The file the browser loads. `__name` stands in for the helper the Worker's bundler wraps inner functions in. */
export const FORM_DRAFT_SCRIPT = `(() => {
const __name = (value) => value;
(${runFormDraftScript.toString()})(window);
})();
`;
