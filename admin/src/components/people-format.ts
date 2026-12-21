// Words for people, passkeys and sessions on Users, Manage a user and Your account: role names,
// passkey algorithms, "Safari on macOS" from a browser's user agent, and short times.

import { formatDayMonth } from "./format";
import type { Role } from "../session";

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", editor: "Editor", author: "Author" };

export const ROLE_CHOICES = [
  { value: "author", label: "Author" },
  { value: "editor", label: "Editor" },
  { value: "owner", label: "Owner" },
];

/** COSE algorithm ids the server accepts, by the name people see. */
const ALGORITHM_NAMES: Record<number, string> = { [-7]: "ES256", [-8]: "EdDSA", [-257]: "RS256", [-48]: "ML-DSA-44", [-49]: "ML-DSA-65", [-50]: "ML-DSA-87" };

export const algorithmName = (algorithm: number): string => ALGORITHM_NAMES[algorithm] ?? `Algorithm ${algorithm}`;

/** The first word of a name, or the part of the email before @, for sentences like "Ends Ben's sessions". */
export const firstName = (person: { name: string; email: string }): string => person.name.trim().split(/\s+/)[0] || person.email.split("@")[0] || person.email;

export const displayName = (person: { name: string; email: string }): string => person.name.trim() || person.email;

const DAY_MS = 86_400_000;
const timeOfDay = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** "Today 09:12", "Yesterday 18:03", then "19 Dec 07:30". */
export function shortWhen(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  const time = timeOfDay.format(date);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${formatDayMonth(iso)} ${time}`;
}

/** "today", "yesterday" or "19 Dec", for "last used today". */
export function dayWord(iso: string, now: Date = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY_MS);
  return days === 0 ? "today" : days === 1 ? "yesterday" : formatDayMonth(iso);
}

/** "Added 2 Dec · last used today · ES256" for a passkey row. */
export const passkeyDetail = (passkey: { created_at: string; last_used_at: string | null; algorithm: number }): string =>
  [`Added ${formatDayMonth(passkey.created_at)}`, passkey.last_used_at ? `last used ${dayWord(passkey.last_used_at)}` : "not used yet", algorithmName(passkey.algorithm)].join(" · ");

interface Agent {
  browser: string;
  system: string;
  /** A short name for the device, such as "iPhone" or "Mac". */
  device: string;
}

// Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: [RegExp, string, string][] = [
  [/iPhone/, "iOS", "iPhone"],
  [/iPad/, "iPadOS", "iPad"],
  [/Android/, "Android", "Android phone"],
  [/Mac OS X|Macintosh/, "macOS", "Mac"],
  [/Windows/, "Windows", "Windows PC"],
  [/CrOS/, "ChromeOS", "Chromebook"],
  [/Linux/, "Linux", "Linux computer"],
];

/** Reads the browser and system from a user agent; unknown parts read as "A browser". */
export function describeAgent(userAgent: string): Agent {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "A browser";
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent));
  return { browser, system: system?.[1] ?? "", device: system?.[2] ?? "Browser" };
}

/** "Safari on macOS". */
export const agentLine = (userAgent: string): string => {
  const agent = describeAgent(userAgent);
  return agent.system ? `${agent.browser} on ${agent.system}` : agent.browser;
};
