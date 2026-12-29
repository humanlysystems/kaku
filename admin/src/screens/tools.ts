// Tools at /tools and /tools/export, as in WordPress: Import brings posts, pages, tags and images
// from another site (each source's steps are at /tools/import/:source), and Export downloads
// everything as one zip. Owners only, like the import and export themselves.

import { exportLink } from "../components/export-everything";
import { card, cardGroup } from "../components/integration-cards";
import type { ImportMarkName } from "../components/integration-marks";
import { group, valueRow } from "../components/settings-rows";
import { emptyState, pageHead, tabs } from "../components/ui";
import { h } from "../dom";
import type { Screen } from "../router";
import { can } from "../session";

const IMPORT_SOURCES: { mark: ImportMarkName; title: string; description: string }[] = [
  { mark: "wordpress", title: "WordPress", description: "The WXR file from Tools › Export in WordPress." },
  { mark: "ghost", title: "Ghost", description: "The JSON file from Export content in Ghost’s settings." },
  { mark: "tumblr", title: "Tumblr", description: "The export file from your blog’s settings in Tumblr." },
  { mark: "medium", title: "Medium", description: "The zip from Download your information in Medium’s settings." },
  { mark: "substack", title: "Substack", description: "The zip from Exports in your Substack settings." },
  { mark: "blogger", title: "Blogger", description: "The Blogger file from your Google Takeout download." },
];

const TABS = [
  { key: "import", label: "Import", to: "/tools" },
  { key: "export", label: "Export", to: "/tools/export" },
] as const;

const importTab = (): HTMLElement =>
  cardGroup(
    "Import from another site",
    IMPORT_SOURCES.map((source) => card({ mark: source.mark, title: source.title, description: source.description, action: { label: "Import", to: `/tools/import/${source.mark}`, ariaLabel: `Import from ${source.title}` } })),
    { intro: "Bring posts, pages, tags and images from another site. You see what was found before anything is added, and the old site is not changed." },
  );

const exportTab = (): HTMLElement =>
  h(
    "div",
    { class: "set-form" },
    group("Export", [valueRow("Export everything", "Every post, page, project and note as an HTML file, with its comments, plus all media. The trash, messages and newsletter subscribers are left out. Asks you to confirm it’s you if your sign-in is older than 10 minutes.", exportLink())], "Database backups and recovery are in Settings › Site versions."),
  );

const screen: Screen = {
  rail: "tools",
  render({ params }) {
    if (!can("settings")) return h("div", { class: "panels" }, pageHead("Tools"), h("section", { class: "panel" }, emptyState("Only owners use these tools", "Ask an owner to import or export the site.")));
    const current = params.tab === "export" ? "export" : "import";
    return h(
      "div",
      { class: "int-stack" },
      pageHead("Tools"),
      tabs("Tools sections", TABS.map((tab) => ({ label: tab.label, to: tab.to, current: tab.key === current }))),
      current === "export" ? exportTab() : importTab(),
    );
  },
};

export default screen;
