// Step 2, Upload (ImportUpload mockup): the export file, what Kaku read from it, and where the old
// site was. Choosing a file sends it at once; Continue opens the preview of what was found.

import { api } from "../api";
import { h, s as svg } from "../dom";
import { href, navigate, navigateFromHere } from "../router";
import { fileSize } from "./format";
import { type ImportFound, type ImportSourceName, importFrame, importGroup } from "./import-parts";
import { withRecentSignIn } from "./reauth";
import { busy, button, showProblem } from "./ui";

/** How to get the file, under the panel. WordPress's is the mockup's; the others follow it. */
const HELP: Record<ImportSourceName, string> = {
  wordpress: "In WordPress, open Tools › Export, choose All content and download the export file. The file holds your posts, pages, tags, categories and authors, and the addresses of your images. Kaku copies the images from the old site while it imports, so keep that site online until the import is done.",
  ghost: "In Ghost, open Settings › Advanced › Import/Export and choose Export content. The JSON file holds your posts, pages, tags and authors, and the addresses of your images. Kaku copies the images from the old site while it imports, so keep that site online until the import is done.",
  tumblr: "In Tumblr, open your blog’s settings and choose Export. Tumblr emails a zip with your posts, their tags and your pictures. Choose that zip here.",
  medium: "In Medium, open Settings › Security and apps and choose Download your information. Medium emails a zip with your stories and drafts. Kaku copies the images from Medium while it imports.",
  substack: "In Substack, open Settings › Exports and create a new export. The zip holds every post, published or not. Kaku copies the images from Substack while it imports.",
  blogger: "In Google Takeout, choose Blogger and download the archive. Inside it, each blog has a feed.atom file with its posts, pages, labels and comments. Choose that file here. Kaku copies the images from Blogger while it imports.",
};

/** What the file picker offers for each source. */
const ACCEPT: Record<ImportSourceName, string> = { wordpress: ".xml", ghost: ".json", tumblr: ".zip", medium: ".zip", substack: ".zip", blogger: ".atom,.xml" };

/** The mockup's file outline; the shared icon set has no file. */
const fileIcon = (): SVGElement =>
  svg("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linejoin": "round", "aria-hidden": "true" }, svg("path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" }), svg("path", { d: "M14 3v5h5" }));

export interface UploadState {
  id: string;
  found: ImportFound;
}

function fileRow(source: ImportSourceName, state: UploadState | null, choose: HTMLButtonElement): HTMLElement {
  const text = state
    ? h("span", { class: "set-label" }, h("span", { class: "imp-file-name" }, state.found.fileName), h("span", { class: "set-hint" }, `${fileSize(state.found.fileBytes)} · ${state.found.fileLabel}, read and ready`))
    : h("span", { class: "set-label" }, h("span", {}, "No file chosen"), h("span", { class: "set-hint" }, `The export file from ${source === "blogger" ? "Google Takeout" : "your old site"}`));
  return h("div", { class: "set-row" }, h("span", { class: "imp-file" }, h("span", { class: "imp-file-icon", "aria-hidden": "true" }, fileIcon()), text), choose);
}

export function uploadScreen(source: ImportSourceName, initial: UploadState | null): HTMLElement {
  let state = initial;
  const picker = h("input", { type: "file", class: "vh", accept: ACCEPT[source], tabindex: "-1", "aria-hidden": "true" });
  const message = h("div", { class: "imp-message" });
  const panelHolder = h("div", {});
  const continueButton = button("Continue", () => state && void navigate(`/tools/import/${source}/${state.id}`), { disabled: !state });

  const cancel = h("a", {
    class: "btn2",
    href: href("/tools"),
    onclick: (event: MouseEvent) => {
      if (!state) return;
      event.preventDefault();
      // The file was read and kept for the preview; Cancel forgets it.
      const go = navigateFromHere();
      void api.delete(`/imports/${state.id}`).catch(() => undefined).finally(() => void go("/tools"));
    },
  }, "Cancel");

  function draw(): void {
    const choose = h("button", { type: "button", class: "set-row-btn", onclick: () => picker.click() }, state ? "Choose another file" : "Choose a file");
    const rows = [fileRow(source, state, choose)];
    if (state?.found.oldOrigin) {
      rows.push(h("div", { class: "set-row" }, h("span", { class: "set-label" }, h("span", {}, "Old site"), h("span", { class: "set-hint" }, "Found in the file. Images are copied from here and old links are redirected from here")), h("span", { class: "imp-count" }, state.found.oldOrigin)));
    }
    panelHolder.replaceChildren(importGroup("Export file", rows, HELP[source]));
    continueButton.disabled = !state;
  }

  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    const choose = panelHolder.querySelector<HTMLButtonElement>(".set-row-btn");
    message.replaceChildren();
    // The server keeps one file waiting, so the one shown is gone once this one arrives.
    continueButton.disabled = true;
    void busy(choose, async () => {
      try {
        const uploaded = await withRecentSignIn(() => api.upload<{ id: string }>(`/imports?source=${source}&filename=${encodeURIComponent(file.name)}`, file), "Importing");
        if (!uploaded) return;
        const sent = uploaded.value;
        const replaced = state;
        state = null;
        if (replaced) await api.delete(`/imports/${replaced.id}`).catch(() => undefined);
        const view = await api.get<{ found: ImportFound }>(`/imports/${sent.id}`);
        state = { id: sent.id, found: view.found };
      } catch (error) {
        showProblem(message, error);
      } finally {
        draw();
      }
    });
  });

  draw();
  return importFrame(source, 2, [cancel, continueButton], [message, panelHolder, picker]);
}
