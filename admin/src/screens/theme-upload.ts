// Upload theme (ThemeUploadPasskey, ThemeUploadCheckFailed and ThemeUploadCheckPassed mockups), for
// owners. Opening it asks for a sign-in in the last 10 minutes first; choosing a zip sends it at once,
// and the server's check decides which screen shows. A zip that fails leaves nothing behind; one that
// passes waits on the server until Install, or for a day.

import { api } from "../api";
import { type Child, h } from "../dom";
import { withRecentSignIn } from "../components/reauth";
import { group } from "../components/settings-rows";
import { type CheckResponse, checkList, manifestFacts, problemsTable, themeFrame, warningList } from "../components/theme-upload-parts";
import { themePreviewPath } from "../components/appearance-themes";
import { sizeText, type UploadLimits, useUploadedThemes, type ThemesResponse } from "../components/uploaded-themes";
import { busy, button, emptyState, errorMessage, linkButton, notice, toast } from "../components/ui";
import { href, navigate, type Screen } from "../router";
import { can } from "../session";

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** "Harbour", from the check: theme.json's name when it could be read, else the zip's name. */
const themeLabel = (result: CheckResponse, zipName: string): string => result.version?.name ?? zipName.replace(/\.zip$/i, "");

function zipRow(zipName: string, result: CheckResponse | null, choose: HTMLButtonElement): HTMLElement {
  const hint = result ? `${sizeText(result.check.zipBytes)}, ${plural(result.check.fileCount, "file")}, checked just now` : "A zip of the theme’s folder";
  return h("div", { class: "set-row" }, h("span", { class: "set-label" }, h("span", { class: "tu-path" }, result ? zipName : "No zip chosen"), h("span", { class: "set-hint" }, hint)), choose);
}

function failedResult(result: CheckResponse, label: string): Child[] {
  const count = result.check.problems.length;
  return [
    group("Check result", [
      h("div", { class: "tu-result" }, h("strong", {}, `${label} can’t be installed`), h("span", {}, `Kaku found ${plural(count, "problem")}. Fix ${count === 1 ? "it" : "them"} in your copy of the theme, zip the folder again and choose the new zip. Nothing from this zip was saved.`)),
    ]),
    problemsTable(result.check.problems),
  ];
}

function passedResult(result: CheckResponse, label: string): Child[] {
  const warnings = result.check.warnings;
  const title = warnings.length ? `${label} passed the check, with ${plural(warnings.length, "warning")}` : `${label} passed the check`;
  // A zip named like an uploaded theme becomes its new version; the text says so, since Install then changes that theme.
  const text = result.newVersionOf
    ? `Install adds it to My themes as version ${result.version!.version} of ${result.newVersionOf.name}, which now has ${result.newVersionOf.version}. Kaku keeps the earlier version to roll back to. If your site uses ${result.newVersionOf.name}, every page is rebuilt with the new version.`
    : "Install adds it to My themes. Your site keeps its current theme until you choose Use this theme and save.";
  return [group("Check result", [h("div", { class: "tu-result" }, h("strong", {}, title), h("span", {}, text)), warnings.length ? warningList(warnings) : null]), manifestFacts(result.version!)];
}

/** The screen before any zip is chosen, and after each check. */
function uploadScreen(limits: UploadLimits): HTMLElement {
  const holder = h("div", {});
  const picker = h("input", { type: "file", class: "vh", accept: ".zip,application/zip", tabindex: "-1", "aria-hidden": "true" });
  const message = h("div", { class: "imp-message" });
  let zipName = "";
  let result: CheckResponse | null = null;

  const install = async (): Promise<void> => {
    const versionId = result?.version?.id;
    if (!versionId) return;
    const done = await withRecentSignIn(() => api.post<ThemesResponse>(`/appearance/themes/versions/${versionId}/install`), "Installing a theme");
    if (!done) return;
    useUploadedThemes(done.value.themes);
    toast(`${result!.version!.name} installed.`);
    await navigate(result!.newVersionOf ? `/appearance/themes/${result!.newVersionOf.id}` : "/appearance");
  };

  function draw(): void {
    const choose = h("button", { type: "button", class: "set-row-btn", onclick: () => picker.click() }, result ? "Choose another zip" : "Choose a zip");
    const cancel = h("a", { class: "btn2", href: href("/appearance") }, "Cancel");
    const actions: Child[] = [cancel];
    if (result?.check.passed && result.version) {
      actions.push(linkButton("Preview", themePreviewPath(result.version.key), { kind: "btn2" }));
      const installButton: HTMLButtonElement = button("Install", () => void busy(installButton, () => install().catch((error: unknown) => message.replaceChildren(notice(errorMessage(error), "danger", "warning")))));
      actions.push(installButton);
    }
    const label = result ? themeLabel(result, zipName) : "";
    const zip = group("Theme zip", [zipRow(zipName, result, choose)], result ? null : `Choose a theme zip of up to ${sizeText(limits.zipBytes)}. Kaku checks every file before anything is installed, and the theme stays private to this site.`);
    const main = [message, zip, ...(result ? (result.check.passed ? passedResult(result, label) : failedResult(result, label)) : [])];
    const aside = result ? checkList(result.check, limits.extensions) : null;
    holder.replaceChildren(themeFrame("Upload theme", actions, [h("div", { class: "tu-columns" }, h("div", { class: "tu-main" }, main), aside), picker]));
  }

  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    message.replaceChildren();
    if (file.size > limits.zipBytes) return void message.replaceChildren(notice(`A theme zip may be at most ${sizeText(limits.zipBytes)}. This one is ${sizeText(file.size)}.`, "danger", "warning"));
    const choose = holder.querySelector<HTMLButtonElement>(".set-row-btn");
    void busy(choose, async () => {
      try {
        const checked = await withRecentSignIn(() => api.upload<CheckResponse>(`/appearance/themes/check?filename=${encodeURIComponent(file.name)}`, file), "Uploading a theme");
        if (!checked) return;
        zipName = file.name;
        result = checked.value;
        draw();
      } catch (error) {
        message.replaceChildren(notice(errorMessage(error), "danger", "warning"));
      }
    });
  });

  draw();
  return holder;
}

const screen: Screen = {
  rail: "appearance",
  async render() {
    if (!can("uploadThemes")) return themeFrame("Upload theme", [], [h("div", { class: "panel" }, emptyState("Owners only", "Ask an owner to upload a theme."))]);
    // "Confirm it's you" comes before the file picker (ThemeUploadPasskey mockup); Cancel there goes back to Themes.
    try {
      const ready = await withRecentSignIn(() => api.post<{ limits: UploadLimits }>("/appearance/themes/upload-ready"), "Uploading a theme");
      if (!ready) {
        void navigate("/appearance", { replace: true });
        return h("div", {});
      }
      return uploadScreen(ready.value.limits);
    } catch (error) {
      return themeFrame("Upload theme", [], [notice(errorMessage(error), "danger", "warning")]);
    }
  },
};

export default screen;
