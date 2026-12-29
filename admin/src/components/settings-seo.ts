// Settings › SEO (Settings mockup): the site's search title, description and share image, the
// crawler switches, llms.txt, verification codes, and previews of how the
// home page looks in search results and link previews.

import { api } from "../api";
import { h } from "../dom";
import { session } from "../session";
import { asideCard, group, inputRow, rowButton, switchRow, twoColumns, valueRow } from "./settings-rows";
import { saveSettings } from "./settings-save";
import type { SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";
import { type MediaItem, pickFiles, uploadFile } from "./upload";
import { refreshRail } from "../shell";

type Seo = SettingsGroups["seo"];

const SUMMARY_MAX = 300;
const SHARE_IMAGE_TYPES = "image/png,image/jpeg,image/webp";
/** The files the site has now: the llms files with their switch on, security.txt with a contact email. */
const generatedFiles = (llmsTxt: boolean, contactEmail: string): string[] => [
  "/sitemap.xml",
  "/robots.txt",
  "/feed.xml",
  "/rss.xml",
  ...(llmsTxt ? ["/llms.txt", "/llms-full.txt"] : []),
  ...(contactEmail ? ["/.well-known/security.txt"] : []),
];

const siteHost = (): string => {
  try {
    return new URL(session.config?.siteOrigin ?? location.origin).host;
  } catch {
    return location.host;
  }
};

export function seoTab(settings: SettingsGroups): SettingsTab {
  const initial = settings.seo;
  let shareImageMediaId = initial.shareImageMediaId;

  const searchTitle = inputRow("Search title", "Shown as the home page’s title in search results", initial.searchTitle, { max: 120, placeholder: settings.general.title });
  const description = inputRow("Default description", "Used when a page has no description of its own", initial.defaultDescription, { rows: 3, max: 300 });
  const answerEngines = switchRow("Let AI answer engines read and cite the site", "OAI-SearchBot, Claude-SearchBot, PerplexityBot, which link back to you in their answers", initial.answerEngines);
  const training = switchRow("Let AI companies train on the site", "GPTBot, ClaudeBot, Google-Extended and CCBot. Off asks them not to, in robots.txt", initial.trainingCrawlers);
  const noindex = switchRow("Hide the whole site from search", "Adds noindex to every page, for a site that isn’t ready yet", initial.noindex);
  const llmsTxt = switchRow("Publish llms.txt and llms-full.txt", "A plain-text guide to the site for AI tools, rebuilt on every publish", initial.llmsTxt);
  const summary = inputRow("Site summary for AI", `The opening of llms.txt, and what AI tools quote when they describe the site. Up to ${SUMMARY_MAX} characters`, initial.llmsSummary, { rows: 3, max: SUMMARY_MAX });
  summary.element.classList.add("set-row-long-hint");
  const google = inputRow("Google Search Console", undefined, initial.googleVerification, { placeholder: "Verification code", max: 100 });
  const bing = inputRow("Bing Webmaster Tools", undefined, initial.bingVerification, { placeholder: "Verification code", max: 100 });

  const resultTitle = h("span", { class: "set-search-title" });
  const resultText = h("span", { class: "set-search-text" });
  const shareImage = h("div", { class: "set-share-image", "aria-hidden": "true" });
  const drawPreviews = () => {
    resultTitle.textContent = searchTitle.input.value.trim() || settings.general.title;
    resultText.textContent = description.input.value.trim() || settings.general.tagline;
  };
  const showShareImage = (media: Pick<MediaItem, "url"> | null) => shareImage.replaceChildren(media ? h("img", { src: media.url, alt: "" }) : "");
  searchTitle.input.addEventListener("input", drawPreviews);
  description.input.addEventListener("input", drawPreviews);
  drawPreviews();
  const stored = shareImageMediaId;
  // One chosen before the answer is the one to show.
  const showStored = (media: MediaItem | null) => void (shareImageMediaId === stored && showShareImage(media));
  if (stored) void api.get<{ media: MediaItem }>(`/media/${stored}`).then((data) => showStored(data.media), () => showStored(null));

  const chooseImage = rowButton(
    "Choose image",
    () =>
      void pickFiles(false, SHARE_IMAGE_TYPES).then(([file]) => {
        if (!file) return;
        void busy(chooseImage, async () => {
          const media = await uploadFile(file, { place: "library" });
          void refreshRail();
          shareImageMediaId = media.id;
          showShareImage(media);
          chooseImage.closest("form")?.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }),
    { ariaLabel: "Choose image for sharing" },
  );

  const files = h("ul", { class: "set-files" });
  const filesHint = h("span", { class: "set-hint" });
  const drawFiles = (hasLlmsTxt: boolean) => {
    files.replaceChildren(...generatedFiles(hasLlmsTxt, settings.general.contactEmail).map((file) => h("li", {}, file)));
    filesHint.textContent = `The feeds are Atom and RSS. ${hasLlmsTxt ? "llms.txt opens with the site summary and links every entry; llms-full.txt holds the text of every post and page. " : ""}These paths can’t be redirected.`;
  };
  drawFiles(initial.llmsTxt);

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns(
      [
        group("Site identity", [searchTitle.element, description.element, valueRow("Share image", "1200 × 630, used when a page has no cover", chooseImage)]),
        group("Search engines and AI answers", [
          answerEngines.element,
          training.element,
          noindex.element,
          valueRow("Structured data", "WebSite on the home page, and Person with your social profiles once Owner name is set; BlogPosting with author, published and updated dates on posts; BreadcrumbList on section pages", h("span", { class: ["set-value", "set-value-short"] }, "Always on")),
        ]),
        group(
          "AI answers (GEO and AEO)",
          [llmsTxt.element, summary.element, valueRow("Answer-ready pages", "Search engines and AI answers read each page’s last update, and each post’s description and author, from its structured data. The theme decides what the page shows.", h("span", { class: ["set-value", "set-value-short"] }, "Always on"))],
          "All of this is rebuilt on every publish, so AI tools never read an old copy.",
        ),
        group("Verification", [google.element, bing.element], "Optional. Proves to Google or Bing that the site is yours. Not needed if you verify by DNS."),
      ],
      [
        asideCard("Search result", h("div", { class: "set-search" }, h("span", { class: "set-search-host" }, siteHost()), resultTitle, resultText)),
        asideCard(
          "Link preview in messages and social apps",
          h("div", { class: "set-link-preview" }, shareImage, h("div", { class: "set-link-preview-text" }, h("span", { class: "set-link-preview-host" }, siteHost().toUpperCase()), h("span", { class: "set-link-preview-title" }, settings.general.title))),
        ),
        asideCard(
          "Generated on every publish",
          files,
          filesHint,
        ),
      ],
    ),
  );

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted: Seo = {
      searchTitle: searchTitle.input.value.trim(),
      defaultDescription: description.input.value.trim(),
      shareImageMediaId,
      answerEngines: answerEngines.input.checked,
      trainingCrawlers: training.input.checked,
      noindex: noindex.input.checked,
      llmsTxt: llmsTxt.input.checked,
      llmsSummary: summary.input.value.trim(),
      googleVerification: google.input.value.trim(),
      bingVerification: bing.input.value.trim(),
    };
    const fields: Record<string, HTMLElement> = {
      searchTitle: searchTitle.input,
      defaultDescription: description.input,
      shareImageMediaId: chooseImage,
      llmsSummary: summary.input,
      googleVerification: google.input,
      bingVerification: bing.input,
    };
    const saved = await busy(saveButton, async () => {
      try {
        await saveSettings("seo", initial, wanted);
        drawFiles(wanted.llmsTxt);
        toast("Settings saved.");
        return true;
      } catch (error) {
        if (!showFieldError(form, error, fields)) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}
