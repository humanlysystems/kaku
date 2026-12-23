// The script a page with Copy link or Share… buttons loads (themes/shared/share.ts draws them). Both
// start hidden. It shows Copy link where the browser can write to the clipboard and Share… where it
// has a share sheet (navigator.share, on phones), and marks the block with data-share-sheet so a
// theme's stylesheet can fold the network links away on phones that have the sheet. Without it the
// plain links stay and nothing is hidden.

export const SHARE_SCRIPT = `(() => {
for (const block of document.querySelectorAll("[data-share]")) {
  const status = block.querySelector(".share-status");
  const copy = block.querySelector("[data-share-copy]");
  if (copy && navigator.clipboard && window.isSecureContext) {
    copy.closest("li").hidden = false;
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(copy.dataset.shareCopy).then(
        () => { if (status) status.textContent = "Link copied"; },
        // A refused write leaves the status empty: the address bar still holds the same link.
        () => { if (status) status.textContent = ""; }
      );
    });
  }
  const sheet = block.querySelector("[data-share-native]");
  if (sheet && typeof navigator.share === "function") {
    sheet.closest("li").hidden = false;
    block.setAttribute("data-share-sheet", "");
    // A visitor closing the sheet without sharing rejects the promise; there is nothing to report.
    sheet.addEventListener("click", () => navigator.share({ url: sheet.dataset.shareNative, title: document.title }).catch(() => {}));
  }
}
})();
`;
