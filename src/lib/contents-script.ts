// The contents script: as the reader scrolls a post, the contents list marks the link to the heading
// they are reading with aria-current="location" (MinimalPostContents mockup). Without it the list
// stays a plain list of links.

/** How far below the top of the window a heading counts as reached, in pixels. */
export const CONTENTS_READ_LINE = 120;

/**
 * The heading being read: the last one whose top has passed the read line, or -1 above the first.
 * CONTENTS_SCRIPT sends this function's own source to the browser, so it keeps to plain code.
 */
export function currentHeading(tops: readonly number[], readLine: number): number {
  let current = -1;
  for (let index = 0; index < tops.length; index++) if ((tops[index] ?? Infinity) <= readLine) current = index;
  return current;
}

/** The file the browser loads on a page with a contents list. */
export const CONTENTS_SCRIPT = `(() => {
const currentHeading = ${currentHeading.toString()};
const links = Array.from(document.querySelectorAll(".contents-list a[href^='#']"));
const headings = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
if (links.length === 0 || headings.some((heading) => !heading)) return;
let queued = false;
const mark = () => {
  queued = false;
  const current = currentHeading(headings.map((heading) => heading.getBoundingClientRect().top), ${CONTENTS_READ_LINE});
  links.forEach((link, index) => (index === current ? link.setAttribute("aria-current", "location") : link.removeAttribute("aria-current")));
};
const queue = () => {
  if (!queued) requestAnimationFrame(mark);
  queued = true;
};
addEventListener("scroll", queue, { passive: true });
addEventListener("resize", queue, { passive: true });
mark();
})();
`;
