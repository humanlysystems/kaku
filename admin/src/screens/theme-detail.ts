// An uploaded theme's page (ThemeUploadedDetail mockup): its preview and every kept version with Roll
// back in the main column, what it declares and Delete theme on the right, and its scripts switch. Owners and editors can open it; only
// owners change anything, and each change asks for a sign-in in the last 10 minutes.

import { api, apiConfig } from "../api";
import { type Child, h, uid } from "../dom";
import { themePreviewPath } from "../components/appearance-themes";
import { itemActions } from "../components/item-actions";
import { newestLoad } from "../components/lists-loading";
import { withRecentSignIn } from "../components/reauth";
import { group, rowButton, switchRow } from "../components/settings-rows";
import { categoryPills, colourText, factRow, fontText, themeFrame } from "../components/theme-upload-parts";
import { sizeText, themeShot, type ThemesResponse, type UploadedTheme, type UploadedVersion, useUploadedThemes } from "../components/uploaded-themes";
import { confirmDialog, emptyState, errorMessage, linkButton, notice, skeleton, toast } from "../components/ui";
import { navigateFromHere, type Screen, type ScreenContext } from "../router";
import { can } from "../session";

const API = "/appearance/themes";

/** "20 Dec 2026, 14:05". */
const uploadedText = (iso: string): string => {
  const date = new Date(iso);
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}, ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};

interface DetailState {
  theme: UploadedTheme;
  activeKey: string;
  owner: boolean;
  /** Runs an owner change, then reads the theme again and draws the page. */
  change: (control: HTMLButtonElement | null, action: () => Promise<ThemesResponse>, reason: string, done: string) => Promise<unknown>;
  /** Runs one change of this theme at a time; the page takes no input meanwhile. */
  run: ReturnType<typeof itemActions>;
}

function previewGroup({ theme }: DetailState): HTMLElement {
  const current = theme.current;
  return group("Preview", [
    h(
      "div",
      { class: "tu-preview" },
      current.screenshot ? themeShot(current.screenshot, theme.name, true) : null,
      h("div", { class: "set-row" }, h("span", { class: "set-hint" }, `Your published pages drawn by ${theme.name} ${current.version}`), linkButton("Open preview", themePreviewPath(current.key), { kind: "btn2", extraClass: "ap-small-button" })),
    ),
  ]);
}

function versionsGroup(state: DetailState): HTMLElement {
  const { theme } = state;
  const row = (version: UploadedVersion) => {
    const action = version.id === theme.current.id
      ? h("span", { class: ["pill", "pill-strong"] }, "Current")
      : state.owner
        ? rowButton("Roll back", (event) => void state.change(event.currentTarget as HTMLButtonElement, () => api.post<ThemesResponse>(`${API}/${theme.id}/rollback`, { versionId: version.id }), "Rolling back a theme", `${theme.name} is back to version ${version.version}.`), { ariaLabel: `Roll back to ${version.version}` })
        : null;
    return h("tr", {}, h("td", {}, h("strong", {}, version.version)), h("td", {}, uploadedText(version.uploadedAt)), h("td", {}, version.uploadedBy), h("td", { class: "tu-action" }, action));
  };
  return group(
    "Versions",
    [h("div", { class: "panel-scroll" }, h("table", { class: ["tbl", "tu-table"] }, h("caption", { class: "vh" }, `Versions of ${theme.name}`), h("thead", {}, h("tr", {}, ["Version", "Uploaded", "By"].map((heading) => h("th", { scope: "col" }, heading)), h("th", { scope: "col" }, h("span", { class: "vh" }, "Action")))), h("tbody", {}, theme.versions.map(row))))],
    "Kaku keeps every version until you delete the theme. Roll back makes that version current and, if your site uses this theme, rebuilds every page; earlier site versions keep the theme files they were built with.",
  );
}

function aboutGroup({ theme }: DetailState): HTMLElement {
  const { manifest } = theme.current;
  return group("About this theme", [
    factRow("Kind", categoryPills(manifest.categories)),
    factRow("Colour", colourText(manifest.modes)),
    factRow("List layouts", manifest.layouts.map((item) => item.label).join(", ")),
    factRow("Fonts", fontText(manifest.fonts)),
    factRow("Size", `${sizeText(theme.current.bytes)}, ${theme.current.fileCount} files`),
  ]);
}

/**
 * The scripts switch. Kaku keeps an uploaded theme's scripts off until an owner turns them on here,
 * with a switch that says plainly what that allows (docs/design.md, "Scripts"). The mockup has no row
 * for it, so it follows the Settings rows under Versions.
 */
function scriptsGroup(state: DetailState): HTMLElement | null {
  const { theme } = state;
  if (!theme.current.scripts.length) return null;
  const files = theme.current.scripts.map((script) => `${script.path} (${sizeText(script.bytes)})`).join(", ");
  const toggle = switchRow("Run this theme’s scripts", `${files}. They run on every page of your site. The public site and the admin share one address, so this theme’s scripts could act for a signed-in owner. Turn them on only for a theme whose scripts you trust.`, theme.scriptsEnabled);
  toggle.input.disabled = !state.owner;
  toggle.input.dataset.savesAtOnce = "";
  toggle.input.addEventListener("change", () => {
    const enabled = toggle.input.checked;
    toggle.input.checked = !enabled;
    void state.change(null, () => api.put<ThemesResponse>(`${API}/${theme.id}/scripts`, { enabled, versionId: theme.current.id }), enabled ? "Turning on a theme’s scripts" : "Turning off a theme’s scripts", enabled ? `${theme.name}’s scripts are on.` : `${theme.name}’s scripts are off.`);
  });
  return group("Scripts", [toggle.element]);
}

function deleteGroup(state: DetailState): HTMLElement | null {
  const { theme } = state;
  if (!state.owner) return null;
  const active = state.activeKey.startsWith(`uploaded-${theme.id}-`);
  const remove = async (control: HTMLButtonElement): Promise<void> => {
    const confirmed = await confirmDialog({ title: `Delete ${theme.name}?`, text: "Deleting removes every version from this site. Earlier site versions keep the files they were built with.", confirm: "Delete", danger: true });
    if (!confirmed) return;
    await state.run(control, async () => {
      const go = navigateFromHere();
      const done = await withRecentSignIn(() => api.delete<ThemesResponse>(`${API}/${theme.id}`), "Deleting a theme");
      if (!done) return;
      useUploadedThemes(done.value.themes);
      toast(`${theme.name} deleted.`);
      await go("/appearance");
    });
  };
  const deleteButton = rowButton("Delete", (event) => void remove(event.currentTarget as HTMLButtonElement), { danger: true });
  deleteButton.disabled = active;
  const textId = uid("delete-why");
  deleteButton.setAttribute("aria-describedby", textId);
  const text = active ? `${theme.name} is the active theme, so it can’t be deleted. Switch to another theme in Themes first.` : `Delete ${theme.name} and every version of it.`;
  return group("Delete theme", [h("div", { class: ["set-row", "tu-delete"] }, h("span", { class: "tu-delete-text", id: textId }, text), deleteButton)], "Deleting removes every version from this site. Earlier site versions keep the files they were built with.");
}

function page(state: DetailState): HTMLElement {
  const { theme } = state;
  const active = state.activeKey.startsWith(`uploaded-${theme.id}-`);
  const actions: Child[] = [];
  if (state.owner) actions.push(h("a", { class: "btn2", href: `${apiConfig.base}${API}/versions/${theme.current.id}/download`, download: "" }, "Download"), linkButton("Upload new version", "/appearance/themes/upload"));
  const pills = h("span", { class: "tu-pills" }, h("span", { class: ["pill", "pill-info"] }, "Uploaded"), active ? h("span", { class: ["pill", "pill-ok"] }, "Active") : null);
  const main = h("div", { class: "tu-main" }, previewGroup(state), versionsGroup(state), scriptsGroup(state));
  const aside = h("aside", { class: ["tu-aside", "tu-aside-groups"] }, aboutGroup(state), deleteGroup(state));
  const frame = themeFrame(theme.name, actions, [h("div", { class: "tu-columns" }, main, aside)]);
  // The pills sit above the title and the version line under it, as in the mockup.
  const head = frame.querySelector(".page-head-text");
  head?.querySelector(".page-kicker")?.replaceWith(pills);
  head?.append(h("span", { class: "tu-sub" }, `Version ${theme.current.version}, by ${theme.current.author}. Private to this site.`));
  return frame;
}

function detail(id: string, context: ScreenContext): HTMLElement {
  const holder = h("div", {}, h("div", { class: ["tu-stack", "late"], "aria-hidden": "true" }, skeleton("30%", 28), skeleton("100%", 160), skeleton("100%", 120)), h("p", { class: "vh", role: "status" }, "Loading the theme"));
  const draw = (themes: UploadedTheme[], activeKey: string): void => {
    if (!context.isCurrent()) return;
    useUploadedThemes(themes);
    const theme = themes.find((item) => item.id === id);
    if (!theme) return void holder.replaceChildren(themeFrame("Theme", [], [h("div", { class: "panel" }, emptyState("No such theme", "This theme is not on the site. It may have been deleted."))]));
    const state: DetailState = {
      theme,
      activeKey,
      owner: can("uploadThemes"),
      run,
      change: (control, action, reason, done) =>
        run(control, async () => {
          const changed = await withRecentSignIn(action, reason);
          if (!changed) return;
          toast(done);
          await load();
        }),
    };
    holder.replaceChildren(page(state));
  };
  const inOrder = newestLoad();
  const load = (): Promise<void> =>
    inOrder(async (isNewest) => {
      try {
        const [listed, settings] = await Promise.all([api.get<ThemesResponse>(API), api.get<{ appearance: { theme: string } }>("/appearance")]);
        if (isNewest()) draw(listed.themes, settings.appearance.theme);
      } catch (error) {
        if (isNewest()) holder.replaceChildren(themeFrame("Theme", [], [notice(errorMessage(error), "danger", "warning")]));
      }
    });
  const run = itemActions(`theme/${id}`, holder, load);
  void load();
  return holder;
}

const screen: Screen = {
  rail: "appearance",
  render(context) {
    if (!can("menusTheme")) return themeFrame("Theme", [], [h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor to change the theme."))]);
    return detail(context.params.id ?? "", context);
  },
};

export default screen;
