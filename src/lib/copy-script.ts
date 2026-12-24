// The script a page with a note's code snippet loads (src/render/body.ts draws the snippet). Each
// Copy button starts hidden. It shows the button where the browser can write to the clipboard, and
// copies the snippet's code on a click. Without it the code stays on the page to select by hand.

export const COPY_SCRIPT = `(() => {
if (!navigator.clipboard || !window.isSecureContext) return;
for (const button of document.querySelectorAll("[data-copy]")) {
  const code = button.closest(".snip")?.querySelector("code");
  if (!code) continue;
  button.hidden = false;
  button.addEventListener("click", () => {
    navigator.clipboard.writeText(code.textContent.replace(/\\n$/, "")).then(
      () => { button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy"; }, 2000); },
      // A refused write leaves the button as it was: the code is still there to select.
      () => {}
    );
  });
}
})();
`;
