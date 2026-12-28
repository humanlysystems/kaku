// Export everything, shown in Tools › Export: every post, page and project as an HTML file, plus all
// media, as one zip. The download asks for a fresh sign-in first when the last one is older than 10 minutes.

import { apiConfig, ApiError, type ApiErrorBody, ownerHeader } from "../api";
import { h } from "../dom";
import { router } from "../router";
import { withRecentSignIn } from "./reauth";
import { errorMessage, toast } from "./ui";

const EXPORT_FALLBACK_NAME = "site-export.zip";

/**
 * The exports under way: Tools draws a new link each time it opens, so there can be more than one. All stop
 * once nobody is signed in on this page any more: on a shared computer the whole site must not land in the
 * downloads after its owner has logged out.
 */
const underWay = new Set<AbortController>();
router.forgetters.push(() => underWay.forEach((stop) => stop.abort()));

/** Reads the export; a refusal comes back as JSON in the API's error shape, so it throws an ApiError. */
async function fetchExport(signal: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`${apiConfig.base}/export`, { headers: ownerHeader(), credentials: "same-origin", cache: "no-store", signal });
  if (!response.ok) {
    if (response.status === 401) apiConfig.onSignedOut();
    const body = (await response.json().catch(() => ({ error: "bad_response", message: "The export could not be made. Try again." }))) as ApiErrorBody;
    throw new ApiError(response.status, body);
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? EXPORT_FALLBACK_NAME;
  return { blob: await response.blob(), filename };
}

/** Saves a downloaded file through a temporary object address, as the export is fetched, not followed. */
function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: filename, class: "vh" });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url));
}

/**
 * Download zip. It is a link to the export, but a click fetches it instead, so a request for a fresh
 * sign-in can show the "Confirm it's you" dialog and then start the download.
 */
export function exportLink(): HTMLElement {
  const link = h("a", { class: "set-row-btn", href: `${apiConfig.base}/export`, download: EXPORT_FALLBACK_NAME }, "Download zip");
  let running = false;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    if (running) return;
    running = true;
    link.setAttribute("aria-disabled", "true");
    toast("Preparing the export…");
    const stop = new AbortController();
    underWay.add(stop);
    withRecentSignIn(() => fetchExport(stop.signal), "Exporting everything")
      .then((result) => result && !stop.signal.aborted && saveFile(result.value.blob, result.value.filename))
      .catch((error: unknown) => !stop.signal.aborted && toast(errorMessage(error), "error"))
      .finally(() => {
        running = false;
        underWay.delete(stop);
        link.removeAttribute("aria-disabled");
      });
  });
  return link;
}
