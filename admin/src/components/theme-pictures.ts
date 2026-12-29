// The picture of each built-in theme, taken by scripts/theme-pictures.mjs. Vite gives each file an address with its
// content hash, so a new picture is never hidden by an old copy in the browser.

const files = import.meta.glob<string>("../../theme-pictures/*.jpg", { eager: true, query: "?url", import: "default" });

/** The size the script takes them in. */
export const THEME_PICTURE = { width: 1280, height: 800 };

/** The address of a built-in theme's picture, or null for an uploaded theme. */
export const themePicture = (name: string): string | null => files[`../../theme-pictures/${name}.jpg`] ?? null;
