// Export everything, shown in Tools › Export: every entry with its comments as files, plus all media, as one zip.
// The browser downloads it by itself, so it shows the progress, can cancel it and writes a large site straight to disk.

import { api, apiConfig } from "../api";
import { h } from "../dom";
import { router } from "../router";
import { withRecentSignIn } from "./reauth";
import { errorMessage, toast } from "./ui";

const ADDRESS = "/export";

/** Changes when nobody is signed in on this page any more: a download asked for before then does not start after it. */
let visit = 0;
router.forgetters.push(() => void (visit += 1));

/**
 * Follows the link to the zip as a click does. The answer is an attachment, so the page stays. The link has no download
 * attribute: WebKit then asks without the sign-in cookie and saves the refusal. The server stops the download by itself once its owner has signed out
 * (src/api/export.ts), as this page has no hold on it.
 */
function startDownload(): void {
  const link = h("a", { href: `${apiConfig.base}${ADDRESS}`, class: "vh" });
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Download zip. It is a link to the export, but a click asks the server first, so a refusal is shown here and a request
 * for a fresh sign-in can show the "Confirm it's you" dialog and then start the download.
 */
export function exportLink(): HTMLElement {
  const link = h("a", { class: "set-row-btn", href: `${apiConfig.base}${ADDRESS}` }, "Download zip");
  let running = false;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    if (running) return;
    running = true;
    link.setAttribute("aria-disabled", "true");
    toast("Preparing the export…");
    const askedIn = visit;
    const isLeft = () => visit !== askedIn;
    withRecentSignIn(() => api.get(`${ADDRESS}/check`), "Exporting everything")
      .then((result) => result && !isLeft() && startDownload())
      .catch((error: unknown) => !isLeft() && toast(errorMessage(error), "error"))
      .finally(() => {
        running = false;
        link.removeAttribute("aria-disabled");
      });
  });
  return link;
}
