// Settings › Email and forms (SettingsEmail mockup): the sending address set at install, the
// contact form, who gets new messages, the bot check and message translation.

import { api } from "../api";
import { h, uid } from "../dom";
import { href } from "../router";
import { session } from "../session";
import { factsCard, group, selectRow, switchRow, twoColumns, valueRow } from "./settings-rows";
import { saveSettings } from "./settings-save";
import type { SettingsData, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type EmailSettings = SettingsGroups["email"];

interface Person {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled_at: string | null;
}

/** "Name (email)", or the address alone for someone who has not set a name. */
const personLabel = (person: Person): string => (person.name.trim() ? `${person.name.trim()} (${person.email})` : person.email);

/** Owners and editors who can sign in; they are the ones who read Messages. */
async function messageReaders(): Promise<Person[]> {
  const { users } = await api.get<{ users: Person[] }>("/users");
  return users.filter((person) => (person.role === "owner" || person.role === "editor") && !person.disabled_at);
}

/** The form shows on the owner's own published page at this address (CONTACT_PAGE_PATH in src/render/comments.ts). */
const CONTACT_PAGE_PATH = "/contact";

async function hasContactPage(): Promise<boolean> {
  const { entries } = await api.get<{ entries: { live_path: string }[] }>(`/entries?type=page&status=published&perPage=100&q=${encodeURIComponent(CONTACT_PAGE_PATH)}`);
  return entries.some((page) => page.live_path === CONTACT_PAGE_PATH);
}

/** What GET /email/this-month answers (src/api/install-details.ts). */
interface MonthCounts {
  month: string;
  messages: number;
  spam: number;
  codesSent: number;
}

const count = (value: number, one: string, many: string): string => `${value.toLocaleString("en-GB")} ${value === 1 ? one : many}`;

/** "7 messages · 2 marked spam" and "12 sign-in codes sent", counted in the site's time zone. */
async function monthFacts(): Promise<string[]> {
  const month = await api.get<MonthCounts>("/email/this-month");
  return [`${count(month.messages, "message", "messages")} · ${month.spam.toLocaleString("en-GB")} marked spam`, `${count(month.codesSent, "sign-in code", "sign-in codes")} sent`];
}

export function emailTab(data: SettingsData): SettingsTab {
  const initial = data.settings.email;
  const contactForm = switchRow("Contact form on /contact", undefined, initial.contactForm);
  void hasContactPage().then((exists) => {
    if (exists) return;
    const hint = h("span", { class: "set-hint", id: uid("hint") }, "Your site has no published page at /contact yet, so visitors don’t see it. ", h("a", { class: "set-note-link", href: href("/pages/new") }, "Add the page"));
    contactForm.element.querySelector(".set-label")!.append(hint);
    contactForm.input.setAttribute("aria-describedby", hint.id);
  }).catch(() => undefined); // The hint is extra help: without the answer the switch works as usual.
  // Until the list arrives, the menu holds the saved choice (or the signed-in owner) only.
  const fallbackId = initial.notifyUserId ?? session.me?.id ?? "";
  // The person who receives each new message, not the sender: mail always comes from mailFrom.
  const recipient = selectRow("Deliver messages to", `Until you choose someone, every owner gets them. Mail comes from ${data.mailFrom}.`, fallbackId, [{ value: fallbackId, label: session.me?.id === fallbackId ? session.me.email : "…" }]);
  // The menu names the signed-in owner while nobody is chosen and every owner gets the messages, so
  // only a choice made here is saved.
  let chosenRecipient = initial.notifyUserId;
  recipient.select.addEventListener("change", () => (chosenRecipient = recipient.select.value || null));
  const translate = switchRow("Translate messages in other languages", "Kaku shows the translation with the original one click away", initial.translateMessages);

  void messageReaders().then((people) => {
    // Someone chosen earlier who can no longer sign in is dropped with the next save, as the mail already
    // goes to the owners instead and the server refuses to keep them.
    if (!people.some((person) => person.id === chosenRecipient)) chosenRecipient = null;
    const current = chosenRecipient ?? people.find((person) => person.id === session.me?.id)?.id ?? people.find((person) => person.role === "owner")?.id ?? "";
    recipient.select.replaceChildren(...people.map((person) => h("option", { value: person.id, selected: person.id === current }, personLabel(person))));
  }).catch(() => {
    // The saved choice stays in the menu and in the next save.
    if (recipient.select.isConnected) toast("The list of people could not be loaded. Reload the page to try again.", "error");
  });

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns(
      [
        group(
          "Sending",
          [valueRow("Sends from", "Cloudflare Email Sending, set up at install", data.mailFrom)],
          "Kaku sends through Cloudflare Email Sending on the Workers Paid plan, which delivers to any address. 3,000 emails a month are included.",
        ),
        group(
          "Contact form",
          [
            contactForm.element,
            recipient.element,
            valueRow("Bot check (Turnstile)", "Required on sign-in and the contact form; invisible for most visitors", h("span", { class: ["pill", "pill-ok"] }, "Required · Active")),
            valueRow("Spam screening", "Turnstile always runs. The AI spam check and Akismet are set in Spam protection", h("a", { class: "set-row-link", href: href("/integrations") }, "Spam protection ›")),
            translate.element,
          ],
          "Kaku doesn’t send automatic replies, so the form can’t be used to send mail to addresses a visitor types in.",
        ),
      ],
      [factsCard("This month", monthFacts)],
    ),
  );

  async function save(saveButton: HTMLButtonElement): Promise<boolean> {
    const wanted: EmailSettings = { contactForm: contactForm.input.checked, notifyUserId: chosenRecipient, translateMessages: translate.input.checked };
    const saved = await busy(saveButton, async () => {
      try {
        await saveSettings("email", initial, wanted);
        toast("Settings saved.");
        return true;
      } catch (error) {
        if (!showFieldError(form, error, { notifyUserId: recipient.select })) throw error;
        return false;
      }
    });
    return saved === true;
  }

  return { element: form, save };
}
