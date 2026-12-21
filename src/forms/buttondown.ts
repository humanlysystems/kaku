// Buttondown, the newsletter service behind the signup form, with the owner's API key. It receives
// only the address the visitor typed.
//
// POST /v1/subscribers with `Authorization: Token <key>` and {email_address}, per
// docs.buttondown.com/api-subscribers-create. No `type` is sent, so Buttondown's default double
// opt-in applies: the address gets a confirmation email and is not subscribed until it confirms,
// which keeps the form from signing up someone else's address. The call goes through fetchBounded,
// so it has a time limit, follows no redirect and reads a bounded answer.

import { fetchBounded, ProviderError } from "../ai/http";
import { readIntegrationKey } from "../ai/keys";

const BUTTONDOWN_SUBSCRIBERS = "https://api.buttondown.com/v1/subscribers";
/** The integration_keys row that holds the Buttondown key. */
export const BUTTONDOWN_KEY_NAME = "buttondown";

export const readButtondownKey = (env: Env): Promise<string | null> => readIntegrationKey(env, BUTTONDOWN_KEY_NAME);

/**
 * "subscribed" when Buttondown took the address, and also when it refused it as a request problem
 * (400, 409 or 422, such as an address already on the list): the visitor's answer must not say
 * whether someone is subscribed. "failed" when the key was refused or Buttondown could not be
 * reached, which the owner needs to see in the logs and the visitor sees as a form that is off.
 */
export async function subscribeToButtondown(key: string, email: string): Promise<"subscribed" | "failed"> {
  try {
    await fetchBounded(BUTTONDOWN_SUBSCRIBERS, {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email_address: email }),
    });
    return "subscribed";
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.status === 400 || error.status === 409 || error.status === 422) return "subscribed";
    // The message never holds the key or the address (see ProviderError).
    console.error(JSON.stringify({ event: "newsletter_signup_failed", status: error.status, message: error.message }));
    return "failed";
  }
}
