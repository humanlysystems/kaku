// What is off in the playground, by admin API route, and what the visitor reads. The server refuses
// these whatever the page shows. Kaku's own router matches them, so an address spelled another way is
// refused exactly when Kaku would have answered it.

import { ADMIN_HEADERS, withHeaders } from "../../src/http/headers";
import { Router } from "../../src/http/router";

export const INVITES_OFF = { title: "Invites are off in the playground.", text: "The playground sends no email. On your own Kaku, an invite goes out from your domain." };

const UPLOADS = "Uploads are off in the playground.";
const PICTURES = `${UPLOADS} Pick one of the sample pictures in Media.`;
const PASSKEYS = "Passkeys are off in the playground, because there is nothing to sign in to.";
const SIGN_IN = "There is no signing in or out in the playground: it ends by itself after 30 minutes.";
const EMAIL = "Changing the sign-in email is off in the playground, because it sends no email.";
const SERVICES = "Connections to other services are off in the playground.";

const off = new Router<null>();
const refuse = (message: string, ...routes: [method: string, pattern: string][]): void => {
  for (const [method, pattern] of routes) off.on(method, pattern, () => withHeaders(Response.json({ error: "playground", message }, { status: 403 }), ADMIN_HEADERS));
};

refuse(PICTURES, ["POST", "/media"], ["POST", "/media/:id/variants/:width"]);
refuse(UPLOADS, ["POST", "/appearance/themes/check"], ["POST", "/appearance/fonts"], ["POST", "/imports"]);
refuse(`${INVITES_OFF.title} ${INVITES_OFF.text}`, ["POST", "/users/invite"], ["POST", "/invites/:id/resend"]);
refuse(PASSKEYS, ["POST", "/me/passkeys"], ["POST", "/me/passkeys/options"], ["DELETE", "/me/passkeys/:id"], ["DELETE", "/users/:id/passkeys/:passkeyId"]);
refuse(EMAIL, ["POST", "/account/email"], ["POST", "/account/email/confirm"]);
refuse(SIGN_IN, ["POST", "/auth/:step"], ["POST", "/auth/:step/:part"], ["DELETE", "/me/sessions/:id"], ["POST", "/me/sessions/end-others"], ["POST", "/me/reauth/code"], ["POST", "/me/reauth/code/verify"], ["POST", "/users/:id/log-out-everywhere"]);
refuse(SERVICES, ["POST", "/integrations/ai/use"], ["PUT", "/integrations/ai/:provider"], ["DELETE", "/integrations/ai/:provider"], ["POST", "/integrations/ai/:provider/test"], ["GET", "/integrations/ai/:provider/models"], ["POST", "/integrations/ai/custom/models"], ["PUT", "/integrations/spam-ai"], ["PUT", "/integrations/akismet"], ["POST", "/integrations/akismet/verify"], ["PUT", "/integrations/web-analytics"], ["PUT", "/integrations/google-analytics"], ["PUT", "/integrations/newsletter"], ["PUT", "/integrations/cloudflare-usage"], ["DELETE", "/integrations/cloudflare-usage"], ["GET", "/dashboard/cloudflare"], ["POST", "/ai/write"]);

/** The refusal for an admin API route that is off, or null when Kaku answers it. */
export async function refusal(method: string, apiPath: string): Promise<Response | null> {
  const match = off.match(method, apiPath);
  return match && match !== "method_not_allowed" ? match.handler(null, match.params) : null;
}
