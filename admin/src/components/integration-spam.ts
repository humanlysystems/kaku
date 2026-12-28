// Spam protection pages: the AI spam check (IntegrationSpamAI and IntegrationSpamAINoModel mockups)
// and Akismet (IntegrationAkismet mockup).

import { api, ApiError } from "../api";
import { h, uid } from "../dom";
import { markSaved, workSoFar } from "../idle";
import { href, navigateFromHere } from "../router";
import { session } from "../session";
import { type IntegrationsData, providerLabel } from "./integrations-types";
import { groupWithCheck, integrationPage, integrationsChange, keyInput, keyRow, removeSection, statusLine } from "./integration-page";
import { controlRow, group, switchRow } from "./settings-rows";
import { withRecentSignIn } from "./reauth";
import { busy, button, errorMessage, showFieldError, toast } from "./ui";

const SPAM_AI_EXPLANATION =
  "A comment it calls spam goes to Spam; one it isn’t sure about waits in Messages › Comments. A contact message it calls spam goes to Spam. The model gets only the name and the text being checked, with the fixed prompt and guardrails, and never decides alone: you see everything it holds back.";

export function spamAiPage(data: IntegrationsData): HTMLElement {
  const hasModel = data.ai !== null;
  const comments = switchRow("Comments", "Score each new comment", hasModel && data.aiSpam.comments);
  const messages = switchRow("Contact messages", "Score each message from the contact form", hasModel && data.aiSpam.messages);
  comments.input.setAttribute("aria-label", "Check comments with AI");
  messages.input.setAttribute("aria-label", "Check contact messages with AI");

  const noModelId = uid("no-model");
  const modelLine = hasModel
    ? h("p", { class: "set-note" }, `Uses ${providerLabel(data.ai!.provider)}. `, h("a", { class: "set-note-link", href: href("/integrations#ai-models") }, "Change the model under AI models"), ".")
    : h("p", { class: "set-note", id: noModelId }, "No AI model is set up, so these are off. ", h("a", { class: "set-note-link", href: href("/integrations#ai-models") }, "Set one up under AI models"), " to use them.");
  // With no model the switches stay off and cannot be turned on; the note under them says why.
  if (!hasModel) {
    for (const { element, input } of [comments, messages]) {
      element.classList.add("int-row-off");
      input.disabled = true;
      input.setAttribute("aria-describedby", `${input.getAttribute("aria-describedby") ?? ""} ${noModelId}`.trim());
    }
  }

  const section = group("Check with AI", [comments.element, messages.element]);
  section.append(modelLine, h("p", { class: "set-note" }, SPAM_AI_EXPLANATION));

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const typed = workSoFar();
    const wanted = { comments: comments.input.checked, messages: messages.input.checked };
    const saved = await busy(saveButton, () => integrationsChange(() => api.put("/integrations/spam-ai", wanted)));
    if (!saved) return;
    markSaved(typed);
    toast("Saved.");
  }

  return integrationPage({ title: "AI spam check", save, main: [section] });
}

const AKISMET_KEY_LENGTH = 12;

export function akismetPage(data: IntegrationsData): HTMLElement {
  const { akismet } = data;
  const key = keyInput(akismet.hasKey, "Paste your API key", AKISMET_KEY_LENGTH);
  const site = h("input", { type: "url", class: ["inp", "set-input"], value: session.config?.siteOrigin ?? location.origin, readonly: true });
  const comments = switchRow("Comments", "Each new comment, after Turnstile and the AI check", akismet.comments);
  const messages = switchRow("Contact messages", "Messages from the contact form as well", akismet.messages);
  const status = statusLine(akismet.hasKey ? "" : "Not checked yet.");

  const check: HTMLButtonElement = button(
    "Check key",
    () =>
      void busy(check, async () => {
        status.show("Checking…", "plain");
        try {
          const body = key.value.trim() ? { key: key.value.trim() } : {};
          // Check key can send a pasted key to Akismet, so it is guarded like a change.
          const result = await withRecentSignIn(() => api.post<{ ok: boolean; message: string }>("/integrations/akismet/verify", body), "Changing integrations");
          if (!result) return status.show("", "plain");
          status.show(result.value.message, result.value.ok ? "ok" : "bad");
        } catch (error) {
          status.show(errorMessage(error), "bad");
        }
      }),
    { kind: "btn2", extraClass: "int-check-btn" },
  );

  const account = groupWithCheck(
    "Account",
    [keyRow("From your Akismet account. Stored encrypted and never shown again", key, akismet.hasKey), controlRow("Site address", "Sent with each check so Akismet knows which site it is", site)],
    check,
    status.element,
  );
  const checks = group("Check with Akismet", [comments.element, messages.element]);
  checks.append(
    h("p", { class: "set-note" }, "A comment that either check calls spam goes to Spam. Mark as spam and Not spam in Messages are reported back to Akismet so it learns your site."),
    h("p", { class: "set-note" }, "Akismet receives the commenter’s name, email, IP address, browser and comment text. It is free for personal sites; business sites need a paid plan."),
  );

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const form = saveButton.closest("form") ?? document.body;
    const body: Record<string, unknown> = { comments: comments.input.checked, messages: messages.input.checked };
    if (key.value.trim()) body.key = key.value.trim();
    const saved = await busy(saveButton, async () => {
      try {
        return await integrationsChange(() => api.put("/integrations/akismet", body), form);
      } catch (error) {
        if (error instanceof ApiError && showFieldError(form, error, { key })) return false;
        throw error;
      }
    });
    if (!saved) return;
    toast("Saved.");
    void go("/integrations/akismet", { replace: true });
  }

  const remove = removeSection("Removing deletes the key. Kaku’s own checks keep running.", "Remove Akismet?", async () => {
    const go = navigateFromHere();
    try {
      if (!(await integrationsChange(() => api.delete("/integrations/akismet")))) return;
      toast("Akismet removed.");
      await go("/integrations");
    } catch (error) {
      toast(errorMessage(error), "error");
    }
  });

  return integrationPage({ title: "Akismet", save, main: [account, checks, akismet.hasKey ? remove : null] });
}
