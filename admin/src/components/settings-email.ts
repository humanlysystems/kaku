// Settings › Email and forms (SettingsEmail mockup): the sending address set at install, the
// contact form, who gets new messages, the bot check and message translation.

import { api } from "../api";
import { h } from "../dom";
import { href } from "../router";
import { session } from "../session";
import { factsCard, group, selectRow, switchRow, twoColumns, valueRow } from "./settings-rows";
import type { SettingsData, SettingsGroups, SettingsTab } from "./settings-types";
import { busy, showFieldError, toast } from "./ui";

type EmailSettings = SettingsGroups["email"];

interface Person {
  id: string;
  email: string;
  role: string;
  disabled_at: string | null;
}

/** Owners and editors who can sign in; they are the ones who read Messages. */
async function messageReaders(): Promise<Person[]> {
  const { users } = await api.get<{ users: Person[] }>("/users");
  return users.filter((person) => (person.role === "owner" || person.role === "editor") && !person.disabled_at);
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
  // Until the list arrives, the menu holds the saved choice (or the signed-in owner) only.
  const fallbackId = initial.notifyUserId ?? session.me?.id ?? "";
  const recipient = selectRow("Send new messages to", "Owners and editors", fallbackId, [{ value: fallbackId, label: session.me?.id === fallbackId ? session.me.email : "…" }]);
  const translate = switchRow("Translate non-English messages", "Kaku shows the translation with the original one click away", initial.translateMessages);

  void messageReaders().then((people) => {
    const current = initial.notifyUserId ?? people.find((person) => person.id === session.me?.id)?.id ?? people.find((person) => person.role === "owner")?.id ?? "";
    recipient.select.replaceChildren(...people.map((person) => h("option", { value: person.id, selected: person.id === current }, person.email)));
  });

  const form = h(
    "form",
    { class: "set-form", onsubmit: (event: SubmitEvent) => event.preventDefault() },
    twoColumns(
      [
        group(
          "Sending",
          // Deferred: a "Verified" mark needs the sending domain's status from Cloudflare; the address shows alone.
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
    const body: EmailSettings = { contactForm: contactForm.input.checked, notifyUserId: recipient.select.value || null, translateMessages: translate.input.checked };
    const saved = await busy(saveButton, async () => {
      try {
        const { settings: stored } = await api.put<{ settings: EmailSettings }>("/settings/email", body);
        Object.assign(initial, stored);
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
