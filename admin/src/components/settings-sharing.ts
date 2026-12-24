// Settings › Reading › Sharing (SettingsReading and SettingsReadingSharingOff mockups): the share
// buttons switch, where the buttons sit, which buttons, and which sections and pages show them.

import { h } from "../dom";
import { group, switchRow, valueRow } from "./settings-rows";
import { SHARE_BUTTONS, type Section, type ShareButton, type SharingSettings } from "./settings-types";
import { segmented } from "./ui";

const BUTTON_LABELS: Record<ShareButton, string> = {
  copy: "Copy link",
  facebook: "Facebook",
  x: "X",
  linkedin: "LinkedIn",
  bluesky: "Bluesky",
  threads: "Threads",
  pinterest: "Pinterest",
  reddit: "Reddit",
  email: "Email",
  native: "Share… (phones)",
};

const PLACEMENTS: { value: SharingSettings["placement"]; label: string }[] = [
  { value: "title", label: "Under the title" },
  { value: "end", label: "Below the post" },
  { value: "both", label: "Both" },
];

const NOTE_ON =
  "Each button is a plain link: no social site’s script loads, nothing tracks the reader, and the cookie notice is unchanged. Instagram cannot take a link from a web page; on phones, Share… opens the phone’s own share sheet, which includes Instagram when it is installed. Each post can turn the buttons off in its Publish step.";
const NOTE_OFF = "Off: posts show no share buttons. Readers can still copy the address from the browser.";

/** The value of "Show on" for Pages, kept apart from section addresses, which always start with /. */
const PAGES_CHOICE = "pages";

export interface CheckGroup {
  element: HTMLElement;
  checked: () => string[];
  first: HTMLInputElement | null;
}

/** A fieldset of checkboxes in four columns, as in the mockup's Buttons and Show on. */
export function checkGroup(legend: string, choices: { value: string; label: string; checked: boolean }[]): CheckGroup {
  const inputs = choices.map((choice) => h("input", { type: "checkbox", class: "set-check-input", value: choice.value, checked: choice.checked }));
  const element = h(
    "fieldset",
    { class: "set-fieldset" },
    h("legend", { class: "set-fieldset-legend" }, legend),
    h("div", { class: "set-checks" }, choices.map((choice, index) => h("label", { class: "set-check" }, inputs[index], choice.label))),
  );
  return { element, checked: () => inputs.filter((input) => input.checked).map((input) => input.value), first: inputs[0] ?? null };
}

export interface SharingPanel {
  element: HTMLElement;
  /** Draws Show on again from the sections the tab holds now, keeping what is ticked. */
  setSections: (sections: Section[]) => void;
  read: () => SharingSettings;
  /** The control a field error for `sharing.buttons` lands under. */
  errorTarget: () => HTMLElement;
}

export function sharingPanel(initial: SharingSettings, sections: Section[]): SharingPanel {
  const enabled = switchRow("Share buttons on posts", "Lets readers share a post, photo or project to social sites", initial.enabled);
  const placement = segmented("Where share buttons appear", initial.placement, PLACEMENTS);
  const placementRow = valueRow("Where they appear", "Under the title sits beside the date; below the post sits above the tags", placement.element);
  const buttons = checkGroup(
    "Buttons",
    SHARE_BUTTONS.map((button) => ({ value: button, label: BUTTON_LABELS[button], checked: initial.buttons.includes(button) })),
  );
  let hidden = new Set(initial.hiddenSections);
  let pages = initial.pages;
  let showOn = showOnGroup(sections);
  const note = h("p", { class: "set-note" });
  const element = group("Sharing", [], note);
  const card = element.querySelector(".set-card")!;

  function showOnGroup(current: Section[]): CheckGroup {
    return checkGroup("Show on", [...current.map((section) => ({ value: section.path, label: section.name, checked: !hidden.has(section.path) })), { value: PAGES_CHOICE, label: "Pages", checked: pages }]);
  }

  /** Remembers what Show on has ticked, so redrawing it keeps the person's choices. */
  function keepShowOn(current: Section[]): void {
    const ticked = new Set(showOn.checked());
    hidden = new Set(current.filter((section) => !ticked.has(section.path)).map((section) => section.path));
    pages = ticked.has(PAGES_CHOICE);
  }

  // A copy of the sections Show on draws now. Reading adds new sections to the array it passed in, so
  // reading that array back would count a section Show on never drew as one the person unticked.
  let shownSections = [...sections];
  // Off shows only the switch (SettingsReadingSharingOff mockup), so the card ends on its last row.
  const draw = () => {
    card.replaceChildren(...(enabled.input.checked ? [enabled.element, placementRow, buttons.element, showOn.element] : [enabled.element]));
    note.textContent = enabled.input.checked ? NOTE_ON : NOTE_OFF;
  };
  enabled.input.addEventListener("change", draw);
  draw();

  return {
    element,
    setSections: (next) => {
      keepShowOn(shownSections);
      shownSections = [...next];
      showOn = showOnGroup(next);
      draw();
    },
    read: () => {
      keepShowOn(shownSections);
      return { enabled: enabled.input.checked, placement: placement.value() as SharingSettings["placement"], buttons: buttons.checked() as ShareButton[], hiddenSections: [...hidden], pages };
    },
    errorTarget: () => buttons.first ?? enabled.input,
  };
}
