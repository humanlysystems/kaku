// Settings at /settings and /settings/:tab: seven tabs (General, Reading, SEO, Email and forms,
// Privacy, Site versions, Security), each one page of grouped panels with Save changes in the header. Owners only;
// the rail hides Settings from everyone else and the server answers them 403.

import { api } from "../api";
import { emailTab } from "../components/settings-email";
import { generalTab } from "../components/settings-general";
import { privacyTab } from "../components/settings-privacy";
import { readingTab } from "../components/settings-reading";
import { groupsSkeleton, loadingAfterDelay } from "../components/settings-rows";
import { securityTab } from "../components/settings-security";
import { seoTab } from "../components/settings-seo";
import type { IntegrationsData } from "../components/integrations-types";
import type { SettingsData, SettingsTab } from "../components/settings-types";
import { versionsTab } from "../components/settings-versions";
import { button, emptyState, errorMessage, notice, pageHead, skeleton, tabs } from "../components/ui";
import { h, replace } from "../dom";
import type { Screen } from "../router";
import { can } from "../session";

interface TabDefinition {
  key: string;
  label: string;
  build: (data: SettingsData, integrations: IntegrationsData | null) => SettingsTab;
  /** Privacy switches services on and off, so it needs what Integrations knows about them. */
  needsIntegrations?: boolean;
}

const TABS: TabDefinition[] = [
  { key: "general", label: "General", build: (data) => generalTab(data.settings.general) },
  { key: "reading", label: "Reading", build: (data) => readingTab(data.settings) },
  { key: "seo", label: "SEO", build: (data) => seoTab(data.settings) },
  { key: "email", label: "Email & forms", build: (data) => emailTab(data) },
  { key: "privacy", label: "Privacy", build: (data, integrations) => privacyTab(data, integrations as IntegrationsData), needsIntegrations: true },
  { key: "versions", label: "Site versions", build: () => versionsTab() },
  { key: "security", label: "Security", build: (data) => securityTab(data.settings.security) },
];

const tabPath = (key: string) => (key === "general" ? "/settings" : `/settings/${key}`);

const LEAVE_WARNING = "You have unsaved changes in Settings. Leave without saving?";
let unsaved = false;

const SKELETON_TAB_WIDTHS = ["70px", "70px", "50px", "80px", "60px", "80px", "70px"];

/** Grey title, button, tabs and rows (LoadingSettings mockup). */
const settingsSkeleton = () =>
  h(
    "div",
    { class: "set-stack" },
    h("div", { class: "set-skeleton-head" }, skeleton("140px", 30), skeleton("120px", 36)),
    h("div", { class: "set-skeleton-tabs" }, SKELETON_TAB_WIDTHS.map((width) => skeleton(width, 30))),
    groupsSkeleton(),
  );

function tabNav(current: string): HTMLElement {
  return tabs(
    "Settings sections",
    TABS.map((tab) => ({ label: tab.label, to: tabPath(tab.key), current: tab.key === current })),
  );
}

/** Draws one tab once the settings are in; the Save button is in the page header. */
function drawTab(holder: HTMLElement, definition: TabDefinition, data: SettingsData, integrations: IntegrationsData | null): void {
  const tab = definition.build(data, integrations);
  const saveButton: HTMLButtonElement | null = tab.save ? button("Save changes", (event) => void saveTab(tab, event.currentTarget as HTMLButtonElement)) : null;
  replace(holder, pageHead("Settings", { actions: saveButton ? [saveButton] : [] }), tabNav(definition.key), tab.element);
  // Any edit marks the tab unsaved until Save changes stores it.
  const markUnsaved = () => (unsaved = true);
  tab.element.addEventListener("input", markUnsaved);
  tab.element.addEventListener("change", markUnsaved);
}

async function saveTab(tab: SettingsTab, saveButton: HTMLButtonElement): Promise<void> {
  if (tab.save && (await tab.save(saveButton))) unsaved = false;
}

const screen: Screen = {
  rail: "settings",
  leaveWarning: () => (unsaved ? LEAVE_WARNING : null),
  render({ params }) {
    unsaved = false;
    if (!can("settings")) return h("div", { class: "panels" }, pageHead("Settings"), h("section", { class: "panel" }, emptyState("Only owners can change settings", "Ask an owner if something here needs to change.")));
    const definition = TABS.find((tab) => tab.key === (params.tab ?? "general"));
    if (!definition) return h("div", { class: "panels" }, pageHead("Settings"), tabNav(""), h("section", { class: "panel" }, emptyState("No such settings tab", "Choose one of the tabs above.")));

    const holder = h("div", { class: "set-stack" });
    const stopLoading = loadingAfterDelay(holder, "Loading settings", settingsSkeleton);
    Promise.all([api.get<SettingsData>("/settings"), definition.needsIntegrations ? api.get<IntegrationsData>("/integrations") : null])
      .then(([data, integrations]) => {
        stopLoading();
        drawTab(holder, definition, data, integrations);
      })
      .catch((error: unknown) => {
        stopLoading();
        replace(holder, pageHead("Settings"), tabNav(definition.key), notice(errorMessage(error), "danger"));
      });
    return holder;
  },
};

export default screen;
