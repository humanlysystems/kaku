// The theme preview (ThemePreview mockup), for owners and editors: the site's own published pages
// drawn by any bundled theme in a frame, with the five themes along the top to flip through, a page
// picker and a desktop or phone size. Nothing changes until Use <theme>, which takes the theme to the
// Appearance draft, where Save changes lists what moves and asks as usual.

import { api } from "../api";
import { type PreviewView, themeByName, themePreviewPath, THEMES, type ThemeDefinition, type ThemeName } from "../components/appearance-themes";
import { emptyState, notice, errorMessage } from "../components/ui";
import { h } from "../dom";
import { icon } from "../icons";
import { href, navigate, router, type Screen } from "../router";
import { can } from "../session";

interface PreviewPage {
  label: string;
  path: string;
}

/** The longest site address the preview keeps in its own address, as the server's limit. */
const MAX_PAGE_PATH = 512;

/** Where the server draws a site page in a theme; see src/admin/preview.ts, themePreviewTarget. */
const frameAddress = (theme: ThemeName, page: string): string => `${router.base}/theme-preview/${theme}${page === "/" ? "" : page}`;

/** The site page a frame address shows, or null for an address outside this theme's preview. */
function pageOfFrame(theme: ThemeName, frame: HTMLIFrameElement): string | null {
  try {
    const prefix = frameAddress(theme, "/");
    const { pathname, search } = frame.contentWindow?.location ?? { pathname: "", search: "" };
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;
    return (pathname.slice(prefix.length) || "/") + search;
  } catch {
    // A frame that left the site's origin cannot be read, and the preview has nothing to follow.
    return null;
  }
}

function viewFrom(query: URLSearchParams): PreviewView {
  const page = query.get("page") ?? "/";
  return { page: page.startsWith("/") && !page.startsWith("//") && page.length <= MAX_PAGE_PATH ? page : "/", phone: query.get("screen") === "phone" };
}

/** The five themes as links; refresh keeps each link on the page and size shown and marks the active theme. */
function themeSwitcher(current: ThemeDefinition): { element: HTMLElement; refresh: (view: PreviewView, active: ThemeName | null) => void } {
  const items = THEMES.map((theme) => {
    const dot = h("span", { class: "tp-active-dot", title: "Active", hidden: true });
    const link = h("a", { class: "tp-seg-item", href: href(themePreviewPath(theme.name)), "aria-current": theme.name === current.name ? "page" : undefined }, theme.label, dot);
    return { theme, link, dot };
  });
  return {
    element: h("nav", { class: "tp-themes", "aria-label": "Theme to preview" }, h("span", { class: "tp-seg" }, items.map((item) => item.link))),
    refresh(view, active) {
      for (const { theme, link, dot } of items) {
        link.href = href(themePreviewPath(theme.name, view));
        dot.hidden = theme.name !== active;
        link.setAttribute("aria-label", `${theme.label}${theme.name === active ? ", active" : ""}`);
      }
    },
  };
}

function deviceSwitch(phone: boolean, choose: (phone: boolean) => void): HTMLElement {
  const choice = (isPhone: boolean, label: string) =>
    h("button", { type: "button", class: "tp-seg-item tp-device", "aria-label": label, title: label, "aria-pressed": String(isPhone === phone), onclick: () => choose(isPhone) }, icon(isPhone ? "phone" : "desktop", 18));
  return h("span", { class: "tp-seg", role: "group", "aria-label": "Screen size" }, choice(false, "Desktop"), choice(true, "Phone"));
}

const screen: Screen = {
  bare: true,
  render(context) {
    if (!can("menusTheme")) return h("main", { class: "screen" }, h("div", { class: "panel" }, emptyState("Owners and editors only", "Ask an owner or editor to change the theme.")));
    const theme = themeByName(context.params.theme ?? "");
    if (theme.name !== context.params.theme) return h("main", { class: "screen" }, h("div", { class: "panel" }, emptyState("No such theme", "Kaku has Minimal, Night, Iki, Ma and Satori.")));
    let view = viewFrom(context.query);
    let active: ThemeName | null = null;

    const frame = h("iframe", { class: "tp-frame", src: frameAddress(theme.name, view.page), title: `Your site in ${theme.label}`, sandbox: "allow-same-origin" });
    const stage = h("main", { class: ["tp-stage", view.phone && "tp-stage-phone"] }, frame);
    const homeOption = h("option", { value: "/" }, "Home");
    const pagePicker = h("select", { class: "tp-page", "aria-label": "Page" }, homeOption);
    pagePicker.value = view.page;
    const switcher = themeSwitcher(theme);
    const keepInAddress = () => {
      history.replaceState(null, "", href(themePreviewPath(theme.name, view)));
      switcher.refresh(view, active);
    };
    switcher.refresh(view, active);

    const showPage = (page: string) => {
      if (![...pagePicker.options].some((option) => option.value === page)) pagePicker.append(h("option", { value: page }, page));
      pagePicker.value = page;
    };
    pagePicker.addEventListener("change", () => {
      view = { ...view, page: pagePicker.value };
      frame.src = frameAddress(theme.name, view.page);
      keepInAddress();
    });
    // A link followed inside the frame moves the picker and the address along, so a theme switch keeps that page.
    frame.addEventListener("load", () => {
      const page = pageOfFrame(theme.name, frame);
      if (!page || page === view.page || page.length > MAX_PAGE_PATH) return;
      view = { ...view, page };
      showPage(page);
      keepInAddress();
    });

    const sizes = deviceSwitch(view.phone, (phone) => {
      view = { ...view, phone };
      stage.classList.toggle("tp-stage-phone", phone);
      for (const button of sizes.querySelectorAll("button")) button.setAttribute("aria-pressed", String((button.getAttribute("aria-label") === "Phone") === phone));
      keepInAddress();
    });
    const actionHolder = h("span", { class: "tp-action" });
    const useButton = h("button", { type: "button", class: "btn tp-use", onclick: () => void navigate(`/appearance?use=${theme.name}`) }, `Use ${theme.label}`);
    const messageHolder = h("div", { class: "tp-message" });

    const bar = h(
      "header",
      { class: "tp-bar" },
      h("a", { class: "tp-back", href: href("/appearance") }, icon("back", 18), "Appearance"),
      h("span", { class: "tp-title" }, h("strong", {}, `Previewing ${theme.label}`), h("small", {}, "Your site, your posts. Nothing changes until you use it.")),
      switcher.element,
      h("span", { class: "tp-tools" }, pagePicker, sizes, actionHolder),
    );

    Promise.all([api.get<{ appearance: { theme: ThemeName } }>("/appearance"), api.get<{ pages: PreviewPage[] }>("/appearance/preview-pages")])
      .then(([appearance, listed]) => {
        if (!context.isCurrent()) return;
        active = appearance.appearance.theme;
        switcher.refresh(view, active);
        pagePicker.replaceChildren(...listed.pages.map((page) => h("option", { value: page.path }, page.label)));
        showPage(view.page);
        actionHolder.replaceChildren(active === theme.name ? h("span", { class: ["pill", "pill-ok", "tp-active"] }, "Active") : useButton);
      })
      .catch((error: unknown) => {
        actionHolder.replaceChildren(useButton);
        messageHolder.replaceChildren(notice(errorMessage(error), "danger", "warning"));
      });
    return h("div", { class: "tp" }, bar, messageHolder, stage);
  },
};

export default screen;
