// A support link's page (IntegrationManage mockup): on or off, the page name or payment link, the
// button text, where the button shows, and a preview of it at the end of a post. One support link
// shows at a time, so setting up another provider replaces the saved one.

import { api } from "../api";
import { h, uid } from "../dom";
import { navigateFromHere } from "../router";
import { type IntegrationsData, type SupportPlacement, type SupportProviderInfo, supportProvider } from "./integrations-types";
import { integrationPage, integrationsChange, optionGroup, removeSection } from "./integration-page";
import { controlRow, group, inputRow, switchRow } from "./settings-rows";
import { busy, errorMessage, notice, showFieldError, toast } from "./ui";

const BUTTON_TEXT_MAX = 30;

const statusHint = (on: boolean, label: string): string => (on ? "On. Turning it off hides the button everywhere within a few minutes; your settings stay." : `Off. Turning it on shows ${label} on the site within a few minutes.`);

/** The page name after the provider's address, such as buymeacoffee.com/ then the name. */
function usernameField(provider: SupportProviderInfo, value: string): { element: HTMLElement; input: HTMLInputElement } {
  const input = h("input", { type: "text", class: "set-affix-input", value, autocomplete: "off", spellcheck: "false", maxlength: 64 });
  const affix = h("span", { class: "set-affix" }, h("span", { class: "set-affix-prefix", "aria-hidden": "true" }, provider.pageBase), input);
  input.id = uid("username");
  const element = controlRow("Username", `Your page is ${provider.pageBase} followed by this name`, affix);
  // controlRow labels the wrapper; the label and the hint belong to the input inside it.
  element.querySelector("label")?.setAttribute("for", input.id);
  const hintId = affix.getAttribute("aria-describedby");
  if (hintId) input.setAttribute("aria-describedby", hintId);
  affix.removeAttribute("aria-describedby");
  return { element, input };
}

/** How the button looks at the end of a post, updated as the text changes. */
function preview(provider: SupportProviderInfo, buttonText: () => string, placement: () => SupportPlacement): { element: HTMLElement; update: () => void } {
  const title = h("h2", { class: "set-aside-title" });
  const label = h("span", {});
  const sample = h("div", { class: "int-preview", "aria-hidden": "true" }, h("span", { class: "int-preview-text" }, "…and nothing that asks for a reply."), h("span", { class: ["int-preview-button", `int-preview-${provider.id}`] }, provider.id === "buymeacoffee" ? "☕ " : null, label));
  const element = h("section", { class: "set-aside-card", "aria-label": "Preview" }, title, sample);
  const update = () => {
    title.textContent = placement() === "end-of-post" ? "Preview · end of a post" : "Preview · Support block";
    label.textContent = buttonText().trim() || provider.defaultButtonText;
  };
  update();
  return { element, update };
}

export function supportPage(providerId: string, data: IntegrationsData): HTMLElement | null {
  const provider = supportProvider(providerId);
  if (!provider) return null;
  const saved = data.support?.provider === provider.id ? data.support : null;
  const other = data.support && !saved ? supportProvider(data.support.provider) : undefined;

  const enabled = switchRow(`Show ${provider.label} on the site`, statusHint(saved?.enabled ?? true, provider.label), saved?.enabled ?? true);
  const hint = enabled.element.querySelector(".set-hint");
  enabled.input.addEventListener("change", () => hint && (hint.textContent = statusHint(enabled.input.checked, provider.label)));

  const username = provider.pageBase ? usernameField(provider, saved?.username ?? "") : null;
  const link = provider.pageBase ? null : inputRow("Payment link", `Paste the link that starts with https://${provider.linkHost}/`, saved?.url ?? "", { type: "url", placeholder: `https://${provider.linkHost}/`, max: 300 });
  const buttonText = inputRow("Button text", `Up to ${BUTTON_TEXT_MAX} characters`, saved?.buttonText ?? provider.defaultButtonText, { max: BUTTON_TEXT_MAX });

  const where = optionGroup(
    "Where it shows",
    [
      { value: "end-of-post", label: "At the end of every post", hint: "After the last paragraph" },
      { value: "block-only", label: "Only where I add a Support block", hint: "Insert it from the + menu in the editor" },
    ],
    saved?.placement ?? "end-of-post",
    "Pages and projects never show it unless you add a Support block to them.",
  );

  const shown = preview(provider, () => buttonText.input.value, () => where.value() as SupportPlacement);
  buttonText.input.addEventListener("input", shown.update);
  for (const input of where.inputs) input.addEventListener("change", shown.update);

  const account = group("Account", [username?.element ?? link!.element, buttonText.element], `Kaku links to your ${provider.pageBase ? "page" : "payment page"}. Payment happens on ${provider.label}, so no card data or keys touch your site.`);

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const form = saveButton.closest("form") ?? document.body;
    const body = {
      provider: provider!.id,
      username: username?.input.value.trim().replace(/^@/, "") ?? "",
      url: link?.input.value.trim() ?? "",
      buttonText: buttonText.input.value.trim(),
      placement: where.value(),
      enabled: enabled.input.checked,
    };
    const stored = await busy(saveButton, async () => {
      try {
        return await integrationsChange(() => api.put("/integrations/support", body), form);
      } catch (error) {
        const fields: Record<string, HTMLElement> = { buttonText: buttonText.input };
        if (username) fields.username = username.input;
        if (link) fields.url = link.input;
        if (showFieldError(form, error, fields)) return false;
        throw error;
      }
    });
    if (!stored) return;
    toast("Saved. The site updates within a few minutes.");
    void go(`/integrations/support/${provider!.id}`, { replace: true });
  }

  const remove = removeSection(
    `Removing deletes the ${provider.pageBase ? "username" : "link"} and settings and takes the button and any Support blocks off the site within a few minutes. Turn it off instead to keep them.`,
    `Remove ${provider.label}?`,
    async () => {
      const go = navigateFromHere();
      try {
        if (!(await integrationsChange(() => api.delete("/integrations/support")))) return;
        toast(`${provider.label} removed.`);
        await go("/integrations");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
  );

  return integrationPage({
    title: provider.label,
    save,
    main: [
      other ? notice(`Saving replaces your ${other.label} link: one support link shows at a time.`, "warn") : null,
      group("Status", [enabled.element]),
      account,
      where.element,
      saved ? remove : null,
    ],
    aside: [shown.element],
  });
}
