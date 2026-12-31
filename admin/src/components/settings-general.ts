// Settings › General (SettingsGeneral mockup): site title, tagline, icon, language and time,
// owner and contact, social profiles, and a preview of the site's name and icon.

import { api } from "../api";
import { h } from "../dom";
import { session, showTabIcon } from "../session";
import { refreshRail } from "../shell";
import { saveSettings } from "./settings-save";
import { asideCard, factsCard, group, inputRow, rowButton, selectRow, twoColumns, valueRow } from "./settings-rows";
import { SOCIAL_PROFILES, socialMark } from "./settings-social";
import type { DateFormat, SettingsGroups, SettingsTab, SocialNetwork } from "./settings-types";
import { fileSize } from "./format";
import { busy, confirmDialog, errorMessage, showFieldError, siteMark, toast } from "./ui";
import { pickFiles, uploadFile } from "./upload";

type General = SettingsGroups["general"];

const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "de", label: "Deutsch" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "hi", label: "हिन्दी" },
  { value: "ja", label: "日本語" },
];

const DATE_FORMATS: DateFormat[] = ["d MMMM yyyy", "MMMM d, yyyy", "yyyy-MM-dd"];
const ICON_TYPES = "image/png,image/jpeg,image/webp";

/** Today's date written in each format, so the choice shows what visitors see. */
function dateExample(format: DateFormat, today: Date = new Date()): string {
  if (format === "yyyy-MM-dd") return [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
  const month = new Intl.DateTimeFormat("en-GB", { month: "long" }).format(today);
  return format === "d MMMM yyyy" ? `${today.getDate()} ${month} ${today.getFullYear()}` : `${month} ${today.getDate()}, ${today.getFullYear()}`;
}

/** "Europe/London (UTC+0)"; the offset is today's, so it shifts with summer time. */
function zoneLabel(zone: string): string {
  try {
    const offset = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
    return `${zone} (${offset === "GMT" ? "UTC+0" : offset.replace("GMT", "UTC").replace("-", "−")})`;
  } catch {
    return zone;
  }
}

function timeZones(current: string): { value: string; label: string }[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  const zones = intl.supportedValuesOf?.("timeZone") ?? [];
  const all = zones.includes(current) ? zones : [current, ...zones];
  return all.map((zone) => ({ value: zone, label: zoneLabel(zone) }));
}

const withCurrent = (choices: { value: string; label: string }[], current: string) => (choices.some((choice) => choice.value === current) ? choices : [{ value: current, label: current }, ...choices]);

/** What "About this install" shows of GET /about (src/api/install-details.ts). */
interface InstallDetails {
  version: string;
  databaseBytes: number | null;
  media: { bytes: number };
}

/**
 * The lines of "About this install". The mockup also names the Cloudflare account, the database and
 * the bucket, and gives the database a limit. The Worker can read none of those without a Cloudflare
 * API token, which Kaku does not hold.
 */
async function installFacts(): Promise<string[]> {
  const about = await api.get<InstallDetails>("/about");
  return [
    `Kaku ${about.version}`,
    `Database: ${about.databaseBytes === null ? "size unknown" : fileSize(about.databaseBytes)}`,
    `Media: ${fileSize(about.media.bytes)} of 10 GB free on R2`,
  ];
}

/** One social profile: the network's mark and name, then the address part and the handle. */
function socialRow(network: SocialNetwork, value: string): { element: HTMLElement; input: HTMLInputElement } {
  const profile = SOCIAL_PROFILES.find((item) => item.network === network)!;
  const input = h("input", { class: "set-affix-input", type: "text", value, placeholder: profile.placeholder, "aria-label": `${profile.label} profile`, autocomplete: "off" });
  const box = h("span", { class: "set-affix" }, profile.prefix ? h("span", { class: "set-affix-prefix" }, profile.prefix) : null, input);
  const element = h("div", { class: "set-row" }, h("span", { class: "set-social-name" }, socialMark(network), profile.label), h("span", { class: ["set-control", "set-control-wide"] }, box));
  return { element, input };
}

export function generalTab(initial: General, origin?: string | null, canAdopt = false): SettingsTab {
  const address = h("span", { class: "set-inline" }, origin || location.origin);
  if (canAdopt && origin) {
    const move = rowButton("Use this domain", async () => {
      if (!await confirmDialog({ title: "Change site address?", text: `Use ${location.origin} instead of ${origin} for public links, feeds and site email?`, confirm: "Use this domain" })) return;
      move.disabled = true;
      try {
        const result = await api.post<{ origin: string }>("/settings/use-domain", { previous: origin });
        address.replaceChildren(result.origin);
        toast("Address saved. Updating site…");
      } catch (error) {
        move.disabled = false;
        toast(errorMessage(error), "error");
      }
    });
    address.append(move);
  }
  const config = session.config;
  let iconMediaId = initial.iconMediaId;
  let iconUrl = config?.iconUrl ?? null;

  const title = inputRow("Site title", undefined, initial.title, { max: 120 });
  const tagline = inputRow("Tagline", "In search results, and under the title in most themes", initial.tagline, { max: 200 });
  const language = selectRow("Site language", "Sets the page language. Dates stay in English.", initial.language, withCurrent(LANGUAGES, initial.language));
  const timeZone = selectRow("Time zone", "Scheduled posts go out in this time zone, and dates on the site use it", initial.timeZone, timeZones(initial.timeZone));
  const dateFormat = selectRow("Date format", "How dates appear on posts and lists", initial.dateFormat, DATE_FORMATS.map((format) => ({ value: format, label: dateExample(format) })));
  const ownerName = inputRow("Owner name", "The site owner, in structured data and, in some themes, on the home page. Each post still shows its own author.", initial.ownerName, { max: 120 });
  const contactEmail = inputRow("Public contact email", "If set, shown on the contact page as a link. Messages from the contact form arrive in Messages either way.", initial.contactEmail, { type: "email", placeholder: "Optional", max: 254 });
  const social = SOCIAL_PROFILES.map((profile) => ({ network: profile.network, ...socialRow(profile.network, initial.social[profile.network] ?? "") }));

  const iconHolder = h("span", { class: "set-icon-mark" });
  const previewMark = h("span", {});
  const previewTitle = h("span", { class: "set-preview-title" });
  const previewTagline = h("span", { class: "set-preview-tagline" });
  const drawPreview = () => {
    const name = title.input.value.trim() || initial.title;
    iconHolder.replaceChildren(siteMark(name, iconUrl));
    previewMark.replaceChildren(siteMark(name, iconUrl, true));
    previewTitle.textContent = name;
    previewTagline.textContent = tagline.input.value.trim();
  };
  title.input.addEventListener("input", drawPreview);
  tagline.input.addEventListener("input", drawPreview);
  drawPreview();

  const replaceIcon = rowButton(
    "Replace",
    () =>
      void pickFiles(false, ICON_TYPES).then(([file]) => {
        if (!file) return;
        void busy(replaceIcon, async () => {
          const media = await uploadFile(file, { place: "library" });
          void refreshRail();
          iconMediaId = media.id;
          iconUrl = media.url;
          drawPreview();
          replaceIcon.closest("form")?.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }),
    { ariaLabel: "Replace site icon" },
  );

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns(
      [
        group("Site", [title.element, tagline.element, valueRow("Site address", "Connected through Cloudflare", address), valueRow("Site icon", "Square PNG, 512 × 512; also the browser tab icon", h("span", { class: "set-inline" }, iconHolder, replaceIcon))]),
        group("Language and time", [language.element, timeZone.element, dateFormat.element]),
        group("Owner and contact", [ownerName.element, contactEmail.element]),
        group(
          "Social links",
          social.map((item) => item.element),
          "Your own profiles. Empty ones are left out. The theme shows them where it places social links (Appearance › Menus), and with an owner name set, search engines get them as your other profiles.",
        ),
      ],
      [asideCard("Preview", h("div", { class: "set-preview" }, previewMark, h("span", { class: "set-preview-text" }, previewTitle, previewTagline))), factsCard("About this install", installFacts)],
    ),
  );

  const fields: Record<string, HTMLElement> = { title: title.input, tagline: tagline.input, language: language.select, timeZone: timeZone.select, dateFormat: dateFormat.select, ownerName: ownerName.input, contactEmail: contactEmail.input, iconMediaId: replaceIcon };
  for (const item of social) fields[`social.${item.network}`] = item.input;

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted: Partial<General> = {
      title: title.input.value.trim(),
      tagline: tagline.input.value.trim(),
      language: language.select.value,
      timeZone: timeZone.select.value,
      dateFormat: dateFormat.select.value as DateFormat,
      iconMediaId,
      ownerName: ownerName.input.value.trim(),
      contactEmail: contactEmail.input.value.trim(),
      social: Object.fromEntries(social.map((item) => [item.network, item.input.value.trim()]).filter(([, handle]) => handle)),
    };
    // An icon that arrives during the save is not stored by it.
    const wantedIconUrl = iconUrl;
    const saved = await busy(saveButton, async () => {
      try {
        const settings = await saveSettings("general", initial, wanted);
        if (session.config) Object.assign(session.config, { siteTitle: settings.title, iconUrl: wantedIconUrl });
        showTabIcon(wantedIconUrl);
        await refreshRail();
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
