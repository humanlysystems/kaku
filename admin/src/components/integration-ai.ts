// One AI provider's page (IntegrationClaude, IntegrationOpenAI, IntegrationGemini, IntegrationGrok,
// IntegrationOllama and IntegrationAI for a custom server): the key and model, Test connection, which
// model Kaku uses, and Remove integration.

import { api } from "../api";
import { h } from "../dom";
import { navigate } from "../router";
import { type AiProviderInfo, CLAUDE_MODELS, type IntegrationsData, type ProviderSummary } from "./integrations-types";
import { groupWithCheck, integrationPage, integrationsChange, keyInput, optionGroup, removeSection, statusLine } from "./integration-page";
import { controlRow } from "./settings-rows";
import { busy, button, errorMessage, showFieldError, toast } from "./ui";

interface TestResult {
  ok: boolean;
  model: string;
  ms: number;
  message: string;
}

interface ModelChoice {
  id: string;
  label: string;
}

/** Whether the provider has what it needs to answer, so models can be listed and tested. */
const canConnect = (provider: AiProviderInfo, summary: ProviderSummary | undefined): boolean => Boolean(summary && (provider.id === "custom" ? summary.baseUrl : summary.hasKey));

function setModelChoices(select: HTMLSelectElement, models: ModelChoice[], current: string): void {
  const choices = current && !models.some((model) => model.id === current) ? [{ id: current, label: current }, ...models] : models;
  select.replaceChildren(...choices.map((model) => h("option", { value: model.id, selected: model.id === current }, model.label)));
  select.disabled = false;
}

/**
 * The Model menu. Claude's models are known before a key is saved; every other provider lists the
 * models its key can use, so the menu waits for a saved key.
 */
function modelSelect(provider: AiProviderInfo, summary: ProviderSummary | undefined, onProblem: (text: string) => void): HTMLSelectElement {
  const select = h("select", { class: ["inp", "set-select", "int-model"] });
  const current = summary?.model ?? "";
  if (!canConnect(provider, summary)) {
    if (provider.id === "claude") setModelChoices(select, CLAUDE_MODELS, current || CLAUDE_MODELS[0]!.id);
    else {
      select.append(h("option", { value: "" }, "Add your key first"));
      select.disabled = true;
    }
    return select;
  }
  select.append(h("option", { value: current }, current ? `${current} · loading the list…` : "Loading models…"));
  void api
    .get<{ models: ModelChoice[] }>(`/integrations/ai/${provider.id}/models`)
    .then(({ models }) => setModelChoices(select, models, current))
    .catch((error: unknown) => {
      setModelChoices(select, provider.id === "claude" ? CLAUDE_MODELS : [], current);
      onProblem(errorMessage(error));
    });
  return select;
}

export function aiProviderPage(provider: AiProviderInfo, data: IntegrationsData): HTMLElement {
  const summary = data.providers.find((item) => item.id === provider.id);
  const inUse = data.ai?.provider === provider.id;
  const isCustom = provider.id === "custom";
  const status = statusLine(canConnect(provider, summary) ? "" : "Not connected yet.");

  const key = keyInput(Boolean(summary?.hasKey), isCustom ? "Paste a key, or leave empty" : "Paste your API key");
  const keyHint = isCustom ? "Optional. Stored encrypted and never shown again" : `Stored encrypted and never shown again. ${provider.keyHint}`;
  const address = h("input", { type: "url", class: ["inp", "set-input"], value: summary?.baseUrl ?? "", placeholder: "https://", autocomplete: "off", maxlength: 500 });
  const modelText = h("input", { type: "text", class: ["inp", "set-input"], value: summary?.model ?? "", autocomplete: "off", maxlength: 200, spellcheck: "false" });
  const modelMenu = isCustom ? null : modelSelect(provider, summary, (text) => status.show(text, "bad"));
  const model = modelMenu ?? modelText;

  const rows = isCustom
    ? [controlRow("Address", "The server’s OpenAI-compatible base address, ending in /v1", address), controlRow("Model", provider.modelHint, modelText), controlRow("API key", keyHint, key)]
    : [controlRow("API key", keyHint, key), controlRow("Model", provider.modelHint, modelMenu!)];
  const customNote = isCustom
    ? "Works with Ollama on your own machine, LM Studio, vLLM and other OpenAI-compatible servers. Kaku runs on Cloudflare, so the server must be reachable from the internet over HTTPS, for example through Cloudflare Tunnel. A server only on your own network can’t be reached."
    : provider.note;

  const use = optionGroup(
    "Use",
    [
      { value: "this", label: `Use ${provider.label}`, hint: "Spam checks and translation go here instead of Workers AI" },
      { value: "workers", label: "Keep using Workers AI", hint: "These settings stay saved for later" },
    ],
    inUse ? "this" : "workers",
    `Kaku sends ${provider.company} the text of comments and contact messages, to check them for spam, and translates contact messages written in another language. When you use Write with AI, it also gets what you ask and the title and text of the entry you’re writing. If it can’t be reached, they wait unchecked and nothing is lost.`,
  );

  let dirty = false;
  const markDirty = () => (dirty = true);

  const fields: Record<string, HTMLElement> = { key, model, baseUrl: address };

  /** Stores the connection; true when it is stored. Field errors show next to their field. */
  async function storeConnection(form: HTMLElement): Promise<boolean> {
    const body: Record<string, string> = { model: model.value.trim() };
    if (key.value.trim()) body.key = key.value.trim();
    if (isCustom) body.baseUrl = address.value.trim();
    try {
      if (!(await integrationsChange(() => api.put(`/integrations/ai/${provider.id}`, body)))) return false;
      key.value = "";
      dirty = false;
      return true;
    } catch (error) {
      if (!showFieldError(form, error, fields)) throw error;
      return false;
    }
  }

  /** Switches Kaku to this provider or back to Workers AI when the Use choice changed. False when the person cancels. */
  async function storeUse(): Promise<boolean> {
    const wantsThis = use.value() === "this";
    if (wantsThis === inUse) return true;
    return integrationsChange(() => api.post("/integrations/ai/use", { provider: wantsThis ? provider.id : "workers-ai" }));
  }

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const form = saveButton.closest("form") ?? document.body;
    const saved = await busy(saveButton, async () => {
      if (!(await storeConnection(form))) return false;
      return storeUse();
    });
    if (!saved) return;
    toast("Saved.");
    // Drawn again, so a newly saved key lists its models and the Use choice shows what is stored.
    void navigate(`/integrations/ai/${provider.id}`, { replace: true });
  }

  const test: HTMLButtonElement = button(
    "Test connection",
    () =>
      void busy(test, async () => {
        // Testing uses the stored connection, so typed changes are saved first.
        if (dirty && !(await storeConnection(test.closest("form") ?? document.body))) return;
        status.show("Testing…", "plain");
        try {
          const result = await api.post<TestResult>(`/integrations/ai/${provider.id}/test`);
          status.show(result.message, result.ok ? "ok" : "bad");
        } catch (error) {
          status.show(errorMessage(error), "bad");
        }
      }),
    { kind: "btn2", extraClass: "int-check-btn" },
  );

  const remove = removeSection(
    isCustom ? "Removing deletes the address, model and key, and if it was in use, Kaku goes back to Workers AI." : "Removing deletes the key and model choice, and if it was in use, Kaku goes back to Workers AI.",
    `Remove ${provider.label}?`,
    async () => {
      try {
        if (!(await integrationsChange(() => api.delete(`/integrations/ai/${provider.id}`)))) return;
        toast(`${provider.label} removed.`);
        await navigate("/integrations");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
  );

  const page = integrationPage({
    title: provider.label,
    save,
    main: [groupWithCheck("Connection", rows, test, status.element, customNote), use.element, summary && canConnect(provider, summary) ? remove : null],
  });
  page.addEventListener("input", markDirty);
  page.addEventListener("change", markDirty);
  return page;
}
