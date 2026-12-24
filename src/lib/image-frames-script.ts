// Loading frames for pictures (the image-loading house rule): a picture sits in a frame of its final
// size (class "shot") whose sheen and spinner show until the file arrives (themes/shared/photos.css).
// The page loads this in <head> without defer, so it runs before the first paint and the browser's
// broken-image icon and alt text never flash. With scripts off, pictures load as usual: every hiding
// rule in photos.css starts with .js.

export const IMAGE_FRAMES_SCRIPT = `document.documentElement.classList.add("js");
// load and error do not bubble, so they are caught in the capture phase, for pictures added later too.
document.addEventListener("load", (event) => {
  if (event.target instanceof HTMLImageElement) event.target.classList.add("loaded");
}, true);
// A failed picture stays hidden. Its frame shows the alt text, never the browser's icon.
document.addEventListener("error", (event) => {
  const frame = event.target instanceof HTMLImageElement && event.target.closest(".shot");
  if (frame) frame.dataset.failed = event.target.alt;
}, true);
`;
