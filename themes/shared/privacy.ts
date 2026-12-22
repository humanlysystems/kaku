// What themes share for the privacy policy and the cookie notice: the footer link, and the layout of
// the notice's card (docs/design/themes/*Cookies.dc.html). The card's markup comes from the shared
// core (src/render/document.ts); colours, borders and corners come from --cookie-* variables that
// each theme sets, with any type of its own.

import type { SiteData } from "../../src/render/types";

/** The footer's Privacy link while the policy is on; nothing when the footer menu already links there. */
export const privacyLinks = (site: SiteData): { label: string; url: string }[] =>
  site.privacyPath && !site.menus.footer.some((link) => link.url === site.privacyPath) ? [{ label: "Privacy", url: site.privacyPath }] : [];

export const privacyCss = String.raw`
/* Cookie notice and privacy policy: shared layout. The card stays under every theme's open menus. */
.cookie-notice{position:fixed;right:24px;bottom:24px;z-index:9;box-sizing:border-box;width:380px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow-y:auto;display:flex;flex-direction:column;gap:16px;padding:20px;border:1px solid var(--cookie-border);border-radius:var(--cookie-radius,0);background:var(--cookie-bg);color:var(--cookie-text);box-shadow:var(--cookie-shadow,none);font-family:var(--cookie-font,inherit);font-size:15px;line-height:1.5;overflow-wrap:anywhere}
.cookie-notice[hidden],.cookie-change[hidden]{display:none}
.cookie-notice:focus{outline:none}
.cookie-notice:focus-visible{outline:2px solid var(--cookie-text);outline-offset:3px}
.cookie-notice p{margin:0}
.cookie-notice a{text-decoration:underline;text-underline-offset:3px}
.cookie-actions{display:flex;gap:10px}
/* Decline and Accept look the same, so neither answer is pushed. */
.cookie-actions button{flex:1;min-height:44px;padding:0 16px;border:var(--cookie-button-border,0);border-radius:var(--cookie-button-radius,0);background:var(--cookie-button-bg);color:var(--cookie-button-text);font:inherit;font-weight:var(--cookie-button-weight,400);cursor:pointer}
.cookie-actions button:focus-visible{outline:2px solid var(--cookie-text);outline-offset:3px}
.prose>.cookie-change{display:inline-block;align-self:flex-start;min-height:44px;margin-top:var(--cookie-change-gap,-12px);padding:0;border:0;background:none;color:var(--cookie-link);font:inherit;font-size:1rem;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.prose>.cookie-change[hidden]{display:none}
.prose>.cookie-change:focus-visible{outline:2px solid currentColor;outline-offset:3px}
.page-body .prose:has(>.policy-updated){max-width:680px}
.prose>.policy-updated{font-size:.875rem;opacity:.75}
@media (max-width:600px){.cookie-notice{right:16px;bottom:16px;left:16px;width:auto;max-width:none}}
@media print{.cookie-notice{display:none}}
`;
