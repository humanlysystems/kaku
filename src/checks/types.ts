// The contract between the public forms (comments and contact messages) and the optional checks that
// run after a submission is stored: the AI spam check, Akismet and message translation.
//
// Kaku's own checks (Turnstile, the hidden field, the per-visitor limit and the first-comment hold)
// run before anything is stored. These run afterwards, away from the visitor's request, so a slow or
// unreachable provider never delays or loses a submission: an item nobody could check stays waiting.

import type { AiProvider } from "../db/settings";

export type CheckedKind = "comment" | "message";

/** What a check is given. The text is data only; prompts never let it steer the model. */
export interface CheckInput {
  kind: CheckedKind;
  id: string;
  name: string;
  email: string | null;
  body: string;
  /** Needed by Akismet only, which the privacy page names when it is on. */
  ip: string;
  userAgent: string;
  /** The page the comment was left on, or the contact page. */
  permalink: string;
}

/**
 * The combined verdict. "spam" moves the item to Spam; "unsure" keeps it waiting for a person;
 * "clean" lets a comment go up when the first-comment hold allows it.
 * "unchecked" means no check is on, or none could answer, and the item waits.
 */
export interface CheckVerdict {
  label: "clean" | "unsure" | "spam" | "unchecked";
  /** 0 is clean and 1 is spam; null when nothing scored it. */
  score: number | null;
}

/** A contact message written in another language, translated for the owner. */
export interface Translation {
  language: string;
  text: string;
  /** Whose AI model translated it. */
  provider: AiProvider;
}
