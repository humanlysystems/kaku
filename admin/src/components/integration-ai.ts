// One AI provider's page (IntegrationClaude, IntegrationOpenAI, IntegrationGemini, IntegrationGrok,
// IntegrationOllama and IntegrationAI for a custom server): the key and model, Test connection, which
// model Kaku uses, and Remove integration.

import { defaultModel, type ModelChoice, modelChoices } from "../../../src/ai/models";
import { api } from "../api";
import { h } from "../dom";
import { markSaved, workSoFar } from "../idle";
import { navigateFromHere, screenGuard } from "../router";
import { type AiProviderInfo, type IntegrationsData, type ProviderSummary } from "./integrations-types";
import { groupWithCheck, integrationPage, integrationsChange, keyInput, keyRow, optionGroup, removeSection, statusLine } from "./integration-page";
import { withRecentSignIn } from "./reauth";
import { controlRow } from "./settings-rows";
import { busy, button, errorMessage, showFieldError, toast } from "./ui";

interface TestResult {
  ok: boolean;
  model: string;
  ms: number;
  message: string;
}

/** Whether the provider has what it needs to answer, so models can be listed and tested. */
const canConnect = (provider: AiProviderInfo, summary: ProviderSummary | undefined): boolean => Boolean(summary && (provider.id === "custom" ? summary.baseUrl : summary.hasKey));

const modelOption = (model: ModelChoice, current: string): HTMLOptionElement => h("option", { value: model.id, selected: model.id === current }, model.label);

/** Kaku's own list first, then whatever else the provider reports. The saved model is always there, even when neither lists it. */
function setModelChoices(select: HTMLSelectElement, known: readonly ModelChoice[], listed: readonly ModelChoice[], current: string): void {
  const others = listed.filter((model) => !known.some((item) => item.id === model.id));
  const isMissing = current !== "" && ![...known, ...others].some((model) => model.id === current);
  const main = isMissing ? [{ id: current, label: current }, ...known] : known;
  const rest = others.map((model) => modelOption(model, current));
  select.replaceChildren(...main.map((model) => modelOption(model, current)), ...(main.length && rest.length ? [h("optgroup", { label: "Other models your key can use" }, rest)] : rest));
  select.disabled = false;
}

/** A hosted provider's Model menu: ready at once with the models Kaku knows, then filled out from the provider when a key is saved. */
function hostedModelMenu(provider: AiProviderInfo, summary: ProviderSummary | undefined, onProblem: (text: string) => void): HTMLSelectElement {
  const select = h("select", { class: ["inp", "set-select", "set-select-full"] });
  const known = modelChoices(provider.id);
  setModelChoices(select, known, [], summary?.model || defaultModel(provider.id));
  if (canConnect(provider, summary)) {
    void api
      .get<{ models: ModelChoice[] }>(`/integrations/ai/${provider.id}/models`)
      .then(({ models }) => setModelChoices(select, known, models, select.value))
      .catch((error: unknown) => onProblem(errorMessage(error)));
  }
  return select;
}

interface CustomServerFields {
  address: HTMLInputElement;
  addressControl: HTMLElement;
  menu: HTMLSelectElement;
}

/**
 * The custom server's address with its Check button, and the Model menu it fills. The menu stays off
 * until the server at this address answers, and goes off again when the address or key changes, so a
 * model is always one that this server has.
 */
function customServerFields(summary: ProviderSummary | undefined, key: HTMLInputElement, status: ReturnType<typeof statusLine>): CustomServerFields {
  const address = h("input", { type: "url", class: ["inp", "set-input"], value: summary?.baseUrl ?? "", placeholder: "https://", autocomplete: "off", maxlength: 500 });
  const menu = h("select", { class: ["inp", "set-select", "set-select-full"] });
  const turnOff = () => {
    menu.replaceChildren(h("option", { value: "" }, "Check the address first"));
    menu.disabled = true;
  };
  let request = 0;

  async function load(list: () => Promise<{ models: ModelChoice[] } | null>): Promise<void> {
    const mine = ++request;
    status.show("Connecting…", "plain");
    try {
      const result = await list();
      // An address edited while this ran makes the answer about another server.
      if (mine !== request) return;
      if (!result) return status.show("", "plain");
      setModelChoices(menu, [], result.models, result.models.some((model) => model.id === summary?.model) ? summary!.model : (result.models[0]?.id ?? ""));
      status.show(`Connected. ${result.models.length} ${result.models.length === 1 ? "model" : "models"} found.`, "ok");
    } catch (error) {
      if (mine !== request) return;
      turnOff();
      status.show(errorMessage(error), "bad");
    }
  }

  const check: HTMLButtonElement = button(
    "Check",
    () => {
      if (!address.value.trim() || !address.reportValidity()) return void address.focus();
      const body = { baseUrl: address.value.trim(), ...(key.value.trim() ? { key: key.value.trim() } : {}) };
      void busy(check, () => load(async () => (await withRecentSignIn(() => api.post<{ models: ModelChoice[] }>("/integrations/ai/custom/models", body), "Changing integrations"))?.value ?? null));
    },
    { kind: "btn2", extraClass: "int-check-btn" },
  );
  for (const input of [address, key]) {
    input.addEventListener("input", () => {
      request++;
      turnOff();
      status.show("", "plain");
    });
  }

  turnOff();
  if (summary?.baseUrl) void load(() => api.get<{ models: ModelChoice[] }>("/integrations/ai/custom/models"));
  return { address, addressControl: h("span", { class: "int-address" }, address, check), menu };
}

export function aiProviderPage(provider: AiProviderInfo, data: IntegrationsData): HTMLElement {
  const summary = data.providers.find((item) => item.id === provider.id);
  const inUse = data.ai?.provider === provider.id;
  const isCustom = provider.id === "custom";
  const status = statusLine(canConnect(provider, summary) ? "" : "Not connected yet.");

  const key = keyInput(Boolean(summary?.hasKey), isCustom ? "Paste a key, or leave empty" : "Paste your API key");
  const keyHint = isCustom ? "Optional. Stored encrypted and never shown again" : `Stored encrypted and never shown again. ${provider.keyHint}`;
  const custom = isCustom ? customServerFields(summary, key, status) : null;
  const model = custom?.menu ?? hostedModelMenu(provider, summary, (text) => status.show(text, "bad"));
  const keyControl = keyRow(keyHint, key, Boolean(summary?.hasKey));
  const modelRow = controlRow("Model", (summary?.hasKey && provider.savedModelHint) || provider.modelHint, model);
  const rows = custom ? [controlRow("Address", "The server’s OpenAI-compatible base address, ending in /v1", custom.address, { shown: custom.addressControl }), keyControl, modelRow] : [keyControl, modelRow];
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
    `Kaku sends ${provider.company} the text of comments and contact messages, to check them for spam, and contact messages to find their language and translate those written in another one. When you use Write with AI, it also gets what you ask and the title and text of the entry you’re writing. If it can’t be reached, they wait unchecked and nothing is lost.`,
  );

  let dirty = false;
  const markDirty = () => (dirty = true);

  const fields: Record<string, HTMLElement> = { key, model, ...(custom ? { baseUrl: custom.address } : {}) };

  /** Stores the connection; true when it is stored. Field errors show next to their field. */
  async function storeConnection(form: HTMLElement): Promise<boolean> {
    if (model.disabled) {
      status.show("Check the address, then choose a model.", "bad");
      return false;
    }
    const body: Record<string, string> = { model: model.value.trim() };
    if (key.value.trim()) body.key = key.value.trim();
    if (custom) body.baseUrl = custom.address.value.trim();
    const typed = workSoFar();
    try {
      if (!(await integrationsChange(() => api.put(`/integrations/ai/${provider.id}`, body), form))) return false;
      // On a page kept for copying another one may have been typed meanwhile.
      if (key.value.trim() === body.key) key.value = "";
      dirty = false;
      // The Use choice is stored apart from the connection, and may still be waiting.
      if ((use.value() === "this") === inUse) markSaved(typed);
      return true;
    } catch (error) {
      if (!showFieldError(form, error, fields)) throw error;
      return false;
    }
  }

  /** Switches Kaku to this provider or back to Workers AI when the Use choice changed. False when the person cancels. */
  async function storeUse(form: HTMLElement, stillHere: () => boolean): Promise<boolean> {
    const wantsThis = use.value() === "this";
    if (wantsThis === inUse) return true;
    return integrationsChange(() => api.post("/integrations/ai/use", { provider: wantsThis ? provider.id : "workers-ai" }), form, stillHere);
  }

  async function save(saveButton: HTMLButtonElement): Promise<void> {
    const go = navigateFromHere();
    const stillHere = screenGuard();
    const form = saveButton.closest("form") ?? document.body;
    const saved = await busy(saveButton, async () => {
      // A saved server that is down leaves the Model menu off. With the address and key untouched there is
      // nothing to store, and the owner can still switch back to Workers AI.
      const savedServerIsDown = model.disabled && custom?.address.value.trim() === summary?.baseUrl && !key.value.trim();
      if (!savedServerIsDown && !(await storeConnection(form))) return false;
      return storeUse(form, stillHere);
    });
    if (!saved) return;
    toast("Saved.");
    // Drawn again, so a newly saved key lists its models and the Use choice shows what is stored.
    void go(`/integrations/ai/${provider.id}`, { replace: true });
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
      const go = navigateFromHere();
      try {
        if (!(await integrationsChange(() => api.delete(`/integrations/ai/${provider.id}`)))) return;
        toast(`${provider.label} removed.`);
        await go("/integrations");
      } catch (error) {
        toast(errorMessage(error), "error");
      }
    },
  );

  const page = integrationPage({
    title: provider.label,
    save,
    main: [groupWithCheck("Connection", rows, test, status.element, customNote), use.element, remove],
  });
  page.addEventListener("input", markDirty);
  page.addEventListener("change", markDirty);
  return page;
}
