// Upload theme (ThemeUploadPasskey, ThemeUploadCheckFailed and ThemeUploadCheckPassed mockups), for
// owners. Opening it asks for a sign-in in the last 10 minutes first; choosing a zip sends it at once,
// and the server's check decides which screen shows. A zip that fails leaves nothing behind; one that
// passes waits on the server until Install, or for a day. The address then names the checked version
// (/appearance/themes/upload/<version id>), so coming back from Preview, or reloading, offers Install again.

import { api } from "../api";
import { type Child, h, uid } from "../dom";
import { withRecentSignIn } from "../components/reauth";
import { group, whileLocked } from "../components/settings-rows";
import { type CheckResponse, checkList, checkStatus, manifestFacts, problemsTable, themeFrame, warningList, zipRow } from "../components/theme-upload-parts";
import { themePreviewPath } from "../components/appearance-themes";
import { sizeText, type UploadLimits, useUploadedThemes, type ThemesResponse } from "../components/uploaded-themes";
import { busy, button, emptyState, errorMessage, linkButton, notice, showProblem, toast } from "../components/ui";
import { href, navigate, navigateFromHere, replaceAddress, type Screen, type ScreenContext } from "../router";
import { can } from "../session";

const UPLOAD_PATH = "/appearance/themes/upload";

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** "Harbour", from the check: theme.json's name when it could be read, failed checks included, else the zip's name. */
const themeLabel = (result: CheckResponse): string => result.version?.name ?? result.check.manifest?.name ?? result.zipName.replace(/\.zip$/i, "");

/** "Check result" over cards of its own: the status, then the problems or the warnings. */
function resultSection(cards: (HTMLElement | null)[]): HTMLElement {
  const headingId = uid("group");
  return h("section", { class: ["set-group", "tu-result-group"], "aria-labelledby": headingId }, h("h2", { class: "set-group-title", id: headingId }, "Check result"), cards);
}

function failedResult(result: CheckResponse, label: string): Child[] {
  const count = result.check.problems.length;
  return [
    resultSection([
      checkStatus(false, `${label} can’t be installed`, `Kaku found ${plural(count, "problem")}. Fix ${count === 1 ? "it" : "them"} in your copy of the theme, zip the folder again and choose the new zip. Nothing from this zip was saved.`),
      problemsTable(result.check.problems),
      // The scripts and a missing dark mode read from theme.json still apply once the problems are fixed.
      result.check.warnings.length ? warningList(result.check.warnings) : null,
    ]),
  ];
}

function passedResult(result: CheckResponse, label: string): Child[] {
  const warnings = result.check.warnings;
  const title = warnings.length ? `${label} passed the check, with ${plural(warnings.length, "warning")}` : `${label} passed the check`;
  // A zip named like an uploaded theme becomes its new version; the text says so, since Install then changes that theme.
  const text = result.newVersionOf
    ? `Install adds it to My themes as version ${result.version!.version} of ${result.newVersionOf.name}, which now has ${result.newVersionOf.version}. Kaku keeps the earlier version to roll back to. If your site uses ${result.newVersionOf.name}, every page is rebuilt with the new version.`
    : "Install adds it to My themes. Your site keeps its current theme until you choose Use this theme and save.";
  return [resultSection([checkStatus(true, title, text), warnings.length ? warningList(warnings) : null]), manifestFacts(result.version!)];
}

/** The screen before any zip is chosen, and after each check; `restored` is the check the address named. */
function uploadScreen(limits: UploadLimits, restored: CheckResponse | null, context: ScreenContext): HTMLElement {
  const holder = h("div", {});
  const picker = h("input", { type: "file", class: "vh", accept: ".zip,application/zip", tabindex: "-1", "aria-hidden": "true" });
  const message = h("div", { class: "imp-message" });
  let result: CheckResponse | null = restored;
  /** Installing opens another screen, and a check replaces the zip Install is about, so each waits for the other. */
  let choose: HTMLButtonElement | null = null;
  let installButton: HTMLButtonElement | null = null;
  const holding = <T>(other: HTMLElement | null, step: () => Promise<T>): Promise<T> => whileLocked(other ? [other] : [], step);

  const install = async (): Promise<void> => {
    const { version, newVersionOf } = result ?? {};
    if (!version) return;
    const go = navigateFromHere();
    const done = await withRecentSignIn(() => api.post<ThemesResponse>(`/appearance/themes/versions/${version.id}/install`), "Installing a theme");
    if (!done) return;
    useUploadedThemes(done.value.themes);
    toast(`${version.name} installed.`);
    await go(newVersionOf ? `/appearance/themes/${newVersionOf.id}` : "/appearance");
  };

  function draw(): void {
    choose = h("button", { type: "button", class: "set-row-btn", onclick: () => picker.click() }, result ? "Choose another zip" : "Choose a zip");
    const cancel = h("a", { class: "btn2", href: href("/appearance") }, "Cancel");
    const actions: Child[] = [cancel];
    installButton = null;
    if (result?.check.passed && result.version) {
      actions.push(linkButton("Preview", themePreviewPath(result.version.key), { kind: "btn2" }));
      installButton = button("Install", () => void busy(installButton, () => holding(choose, install).catch((error: unknown) => showProblem(message, error))));
      actions.push(installButton);
    }
    const label = result ? themeLabel(result) : "";
    const zip = group("Theme zip", [zipRow(result?.zipName ?? "", result?.check ?? null, choose)], result ? null : `Choose a theme zip of up to ${sizeText(limits.zipBytes)}. Kaku checks every file before anything is installed, and the theme stays private to this site.`);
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
    void busy(choose, () => holding(installButton, async () => {
      try {
        const checked = await withRecentSignIn(() => api.upload<CheckResponse>(`/appearance/themes/check?filename=${encodeURIComponent(file.name)}`, file), "Uploading a theme");
        if (!checked || !context.isCurrent()) return;
        result = checked.value;
        // Only a passed check is kept on the server, so only it gets an address of its own.
        replaceAddress(href(result.check.passed && result.version ? `${UPLOAD_PATH}/${result.version.id}` : UPLOAD_PATH));
        draw();
      } catch (error) {
        showProblem(message, error);
      }
    }));
  });

  draw();
  return holder;
}

/**
 * The check of the version the address names, so Install is offered again. A version installed or
 * cleared meanwhile leaves the empty upload screen, with the server's reason as a toast.
 */
async function restoredCheck(context: ScreenContext): Promise<CheckResponse | null> {
  const versionId = context.params.version;
  if (!versionId) return null;
  try {
    return await api.get<CheckResponse>(`/appearance/themes/versions/${encodeURIComponent(versionId)}/check`);
  } catch (error) {
    // The address is another screen's by then.
    if (!context.isCurrent()) return null;
    replaceAddress(href(UPLOAD_PATH));
    toast(errorMessage(error), "error");
    return null;
  }
}

const screen: Screen = {
  rail: "appearance",
  async render(context) {
    if (!can("uploadThemes")) return themeFrame("Upload theme", [], [h("div", { class: "panel" }, emptyState("Owners only", "Ask an owner to upload a theme."))]);
    // "Confirm it's you" comes before the file picker (ThemeUploadPasskey mockup); Cancel there goes back to Themes.
    try {
      const ready = await withRecentSignIn(() => api.post<{ limits: UploadLimits }>("/appearance/themes/upload-ready"), "Uploading a theme");
      if (!ready) {
        // Leaving closes the dialog too, and then the screen gone to stays.
        if (context.isCurrent()) void navigate("/appearance", { replace: true });
        return h("div", {});
      }
      return uploadScreen(ready.value.limits, await restoredCheck(context), context);
    } catch (error) {
      return themeFrame("Upload theme", [], [notice(errorMessage(error), "danger", "warning")]);
    }
  },
};

export default screen;
