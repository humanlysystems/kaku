// Minimal's one stylesheet. Colours are variables so light, dark and the visitor's own setting share
// every rule; --accent, --font-heading and --font-body come from Style settings. Sizes are in rem so
// the text size setting scales the whole page. Measurements follow the Minimal mocks.

import { formsCss } from "../shared/forms-style";
import { privacyCss } from "../shared/privacy";

// The dark palette is written once and used twice: for data-mode="dark", and for data-mode="auto"
// when the visitor's system asks for dark.
const DARK = `
  color-scheme: dark;
  --bg: #121214;
  --text: #F2F2F4;
  --muted: #A1A1A6;
  --secondary: #C7C7CC;
  --line: #2C2C2E;
  --chip-line: #3A3A3C;
  --slot: #1E1E21;
  --off: #48484A;
  --invert-bg: #F2F2F4;
  --invert-text: #121214;
  --field-line: #636366;
  --field-bg: #1E1E21;
  /* An accent picked for white pages can be too dark on #121214. The manifest names the dark tone of
     some accents; mixing in white keeps the others legible. */
  --accent-text: var(--accent-on-dark, color-mix(in oklab, var(--accent, #C2410C) 70%, #FFFFFF));
`;

export const css = String.raw`
@font-face { font-family: "IBM Plex Sans"; font-style: normal; font-weight: 400; font-display: swap; src: asset(plex-400) format("woff2"); }
@font-face { font-family: "IBM Plex Sans"; font-style: normal; font-weight: 500; font-display: swap; src: asset(plex-500) format("woff2"); }
@font-face { font-family: "IBM Plex Sans"; font-style: normal; font-weight: 600; font-display: swap; src: asset(plex-600) format("woff2"); }

:root {
  color-scheme: light;
  --bg: #FFFFFF;
  --text: #1D1D1F;
  --muted: #6E6E73;
  --secondary: #48484A;
  --line: #E5E5EA;
  --chip-line: #D2D2D7;
  --slot: #EEF0F2;
  --off: #D2D2D7;
  --invert-bg: #1D1D1F;
  --invert-text: #FFFFFF;
  --accent-text: var(--accent, #C2410C);
  --field-line: #8E8E93;
  --field-bg: #FFFFFF;
  --ui: "IBM Plex Sans", -apple-system, system-ui, sans-serif;
  --reading: var(--font-body, Charter), Charter, "Iowan Old Style", Georgia, serif;
  --title: var(--font-heading, Charter), Charter, "Iowan Old Style", Georgia, serif;
  --radius: 0px;
  --frame: 680px;
  --wide: 1040px;
  --gutter: 24px;
}
[data-mode="dark"] { ${DARK} }
@media (prefers-color-scheme: dark) {
  [data-mode="auto"] { ${DARK} }
}
[data-rounded] { --radius: 6px; }

html { font-size: 100%; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
[data-text-size="small"] { font-size: 93.75%; }
[data-text-size="large"] { font-size: 112.5%; }

*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--ui); font-size: 0.9375rem; line-height: 1.5; }
a { color: inherit; text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 3px; }
a:focus-visible, summary:focus-visible { outline: 2px solid var(--text); outline-offset: 3px; border-radius: 4px; }
ul, ol { list-style: none; margin: 0; padding: 0; }
img { max-width: 100%; height: auto; }
h1, h2, h3, p, figure { margin: 0; }

.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.skip-link { position: absolute; left: 12px; top: -100px; z-index: 20; padding: 10px 16px; border-radius: 22px; background: var(--invert-bg); color: var(--invert-text); font-weight: 600; }
.skip-link:focus { top: 12px; }

/* Frame: header, main and footer share one centred column. */
.page { min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; }
.frame { flex: 1; display: flex; flex-direction: column; }
.layout-wide { --frame: var(--wide); }
.site-header, .site-footer, main { width: 100%; max-width: var(--frame); margin: 0 auto; }
.site-header { padding: 40px var(--gutter) 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; }
main { flex: 1; padding: 72px var(--gutter) 80px; }
main:focus { outline: none; }

.site-mark { box-sizing: content-box; width: 32px; height: 32px; border-radius: 50%; border: 1.5px solid var(--text); display: flex; align-items: center; justify-content: center; overflow: hidden; font-size: 0.75rem; font-weight: 600; flex: none; }
.site-mark:hover { text-decoration: none; }
.site-mark img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; }

/* Header menu at the top, with one level of sub-items in a drop-down. */
.menu-desktop > ul { display: flex; flex-wrap: wrap; gap: 6px 22px; font-size: 0.875rem; color: var(--muted); }
.menu-desktop a[aria-current] { color: var(--text); }
.menu-desktop .has-children { position: relative; }
.menu-desktop .has-children > ul { display: none; position: absolute; top: 100%; left: -14px; z-index: 5; min-width: 180px; margin-top: 8px; padding: 10px 14px; flex-direction: column; gap: 8px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; }
/* A transparent bridge keeps the drop-down open while the pointer crosses the gap above it. */
.menu-desktop .has-children > ul::before { content: ""; position: absolute; left: 0; right: 0; top: -10px; height: 10px; }
.menu-desktop .has-children:hover > ul, .menu-desktop .has-children:focus-within > ul { display: flex; }

/* Phone menu: a <details> whose open panel covers the page. */
.menu-phone { display: none; }
.menu-phone > summary { list-style: none; min-height: 44px; display: inline-flex; align-items: center; font-size: 0.875rem; color: var(--text); cursor: pointer; }
.menu-phone > summary::-webkit-details-marker { display: none; }
.menu-open, .menu-close { display: inline-flex; align-items: center; gap: 8px; }
.menu-close, .menu-phone[open] .menu-open { display: none; }
.menu-phone[open] .menu-close { display: inline-flex; }
.menu-phone-panel { position: fixed; inset: 0; z-index: -1; overflow-y: auto; padding: 104px 20px 40px; background: var(--bg); }
.menu-phone-list { border-top: 1px solid var(--line); }
.menu-phone-list a { display: flex; align-items: center; min-height: 57px; border-bottom: 1px solid var(--line); font-size: 1.5rem; font-weight: 500; }
.menu-phone-list ul a { padding-left: 20px; font-size: 1.125rem; min-height: 48px; }
.menu-phone-extra { display: flex; flex-wrap: wrap; gap: 0 20px; margin-top: calc(32px - (44px - 1.5em) / 2); font-size: 0.875rem; color: var(--muted); }
.menu-phone-extra a { display: inline-flex; align-items: center; min-height: 44px; }

/* Footer: footer menu, feed and social links on one line, the credit line beside them. */
.site-footer { padding: 24px var(--gutter) 40px; border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; font-size: 0.8125rem; color: var(--muted); }
.site-footer nav { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.footer-menu, .footer-extra { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.footer-menu:empty { display: none; }

/* Shared type. */
.stack { display: flex; flex-direction: column; gap: 64px; }
.label { font-size: 0.8125rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.more-link { align-self: flex-start; font-size: 0.875rem; font-weight: 500; color: var(--accent-text); }
.list-head { display: flex; flex-direction: column; gap: 8px; }
.list-title { font-size: 1.75rem; line-height: 1.2; font-weight: 600; letter-spacing: -0.01em; }
.list-subtitle { font-size: 1rem; color: var(--muted); }

/* Home. */
.intro { display: flex; flex-direction: column; gap: 4px; }
.intro-name { font-size: 1rem; font-weight: 600; }
.intro-tagline { font-size: 1rem; color: var(--muted); }
.intro-text { max-width: 520px; font-size: 1.0625rem; line-height: 1.6; }
:is(.intro-name, .intro-tagline) + .intro-text { margin-top: 20px; }
.intro-text + .intro-text { margin-top: 12px; }
.home-block { display: flex; flex-direction: column; gap: 28px; }
.home-block:has(.project-rows) { gap: 16px; }

/* List by year. */
.year-list { display: flex; flex-direction: column; gap: 36px; }
.home-block .year-list { gap: 28px; }
.year-group { display: flex; flex-direction: column; gap: 10px; }
.year { font-size: 0.9375rem; font-weight: 600; }
.dated-list { display: flex; flex-direction: column; }
.dated-row { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 16px; padding: 6px 0; }
.dated-row.no-date { grid-template-columns: minmax(0, 1fr); }
.dated-row time { color: var(--muted); font-variant-numeric: tabular-nums; }
.dated-list-long .dated-row { grid-template-columns: 112px minmax(0, 1fr); }

/* Cards: covers at the theme's 3:2 shape; a post without one keeps a bordered text card. */
.cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 40px 28px; }
.cards-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.card, .tile { display: flex; flex-direction: column; gap: 10px; }
.card:hover, .tile:hover { text-decoration: none; }
.card:hover .card-title, .tile:hover .tile-title { text-decoration: underline; text-underline-offset: 3px; }
.card-image { width: 100%; aspect-ratio: 3 / 2; object-fit: cover; border-radius: var(--radius); background: var(--slot); }
.card-text { padding: 20px 18px 20px 20px; border: 1px solid var(--line); border-radius: max(var(--radius), 6px); }
.card-date { font-size: 0.8125rem; color: var(--muted); }
.card-title { font-size: 1.125rem; line-height: 1.35; font-weight: 600; }
.card-excerpt { color: var(--muted); }

/* Masonry: photos keep their own shape. */
.masonry { column-count: 3; column-gap: 24px; }
.masonry > li { break-inside: avoid; margin: 0 0 24px; }
.tile { gap: 8px; }
.tile-image { width: 100%; height: auto; border-radius: var(--radius); background: var(--slot); }
.tile-title { font-size: 0.875rem; font-weight: 500; }
.tile.card-text .tile-title { font-size: 1.125rem; font-weight: 600; line-height: 1.35; }

/* Projects. */
.project-rows > li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 16px; padding: 12px 0; border-top: 1px solid var(--line); }
.project-rows > li:last-child { border-bottom: 1px solid var(--line); }
.project-name { font-weight: 500; }
.project-status { font-size: 0.8125rem; color: var(--muted); }
.project-line { grid-column: 1 / -1; color: var(--muted); }
.project-group { display: flex; flex-direction: column; gap: 6px; }
.project { display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; gap: 4px 16px; padding: 18px 0; border-top: 1px solid var(--line); }
.project.no-icon { grid-template-columns: minmax(0, 1fr) auto; }
.project > .project-icon { grid-row: span 3; }
.project-icon { width: 56px; height: 56px; border-radius: 12px; object-fit: cover; background: var(--slot); }
.project-icon-empty { display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 1.375rem; font-weight: 500; }
.project-title { font-size: 1.0625rem; font-weight: 600; }
.project .project-line, .project .project-links { grid-column: 2 / -1; }
.project.no-icon .project-line, .project.no-icon .project-links { grid-column: 1 / -1; }
.project-links { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.875rem; }
.project-link { color: var(--muted); text-decoration: underline; text-underline-offset: 3px; }
.project-links .more-link { align-self: auto; }

/* Pages of a list. */
.pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding-top: 20px; border-top: 1px solid var(--line); font-size: 0.875rem; }
.pager ol { display: flex; gap: 4px; }
.pager-newer { color: var(--muted); }
.pager-older { color: var(--accent-text); font-weight: 500; }
.pager-off { color: var(--off); }
.pager-number, .pager-gap { display: inline-flex; width: 36px; height: 36px; align-items: center; justify-content: center; border-radius: 18px; }
.pager-number[aria-current="page"] { background: var(--invert-bg); color: var(--invert-text); font-weight: 600; }

/* Entries: a 960px main holds the 912px wide cover; text sits in a 680px column inside it. */
.view-entry main { max-width: 960px; }
.view-entry.width-full main { max-width: none; }
.col { width: 100%; max-width: calc(680px - 2 * var(--gutter)); margin-inline: auto; }
.width-wide .col { max-width: 912px; }
.width-full .col { max-width: none; }
.post, .page-entry, .project-entry { display: flex; flex-direction: column; gap: 32px; }
.page-entry { gap: 28px; }
.entry-head { display: flex; flex-direction: column; gap: 14px; }
.post-meta { font-size: 0.875rem; color: var(--muted); }
.entry-title { font-family: var(--title); font-size: 2.5rem; line-height: 1.15; letter-spacing: -0.015em; font-weight: 700; }
.standfirst { font-family: var(--reading); font-size: 1.3125rem; line-height: 1.5; color: var(--secondary); }
.cover-full { width: 100%; }
.cover img { display: block; width: 100%; border-radius: var(--radius); background: var(--slot); }
.cover-full img { aspect-ratio: 16 / 9; object-fit: cover; }
.cover-inline img { aspect-ratio: 3 / 2; object-fit: cover; }
.page-portrait { width: 160px; }
.page-portrait img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 50%; background: var(--slot); }
.post-foot { display: flex; flex-direction: column; gap: 20px; }
.byline { font-size: 0.875rem; color: var(--muted); }
.tags { display: flex; flex-wrap: wrap; gap: 8px; font-size: 0.8125rem; }
.tags a { position: relative; display: inline-block; padding: 4px 10px; border: 1px solid var(--chip-line); border-radius: 14px; color: var(--secondary); }
.post-nav { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; padding-top: 20px; border-top: 1px solid var(--line); font-size: 0.875rem; }
.post-nav a { display: flex; flex-direction: column; gap: 2px; }
.post-nav-label { color: var(--muted); }
.post-nav-title { font-weight: 500; }
.post-nav a:hover .post-nav-title { text-decoration: underline; text-underline-offset: 3px; }
.post-nav-newer { grid-column: 2; text-align: right; }
.project-entry .project-icon { margin-bottom: 4px; }

/* Reading text. */
.prose > * + * { margin-top: 22px; }
.prose > :first-child { margin-top: 0; }
.prose p, .prose li { font-family: var(--reading); font-size: 1.1875rem; line-height: 1.7; }
.prose h2, .prose h3, .prose h4 { font-family: var(--ui); font-weight: 600; line-height: 1.3; }
.prose h2 { font-size: 1.375rem; margin-top: 34px; }
.prose h3 { font-size: 1.125rem; margin-top: 30px; }
.prose h4 { font-size: 1rem; margin-top: 26px; }
.prose a { color: var(--accent-text); text-decoration: underline; text-underline-offset: 3px; }
.prose ul, .prose ol { padding-left: 22px; display: flex; flex-direction: column; gap: 8px; }
.prose ul { list-style: disc; }
.prose ol { list-style: decimal; }
.prose li { line-height: 1.6; }
.prose li > ul, .prose li > ol { margin-top: 8px; }
.prose blockquote { margin: 30px 0 8px; padding: 0 0 0 20px; border-left: 3px solid var(--accent-text); }
.prose blockquote + * { margin-top: 30px; }
.prose blockquote p { font-size: 1.5rem; line-height: 1.45; font-style: italic; }
.prose img { display: block; border-radius: var(--radius); }
/* Pages set their headings a little looser than posts, and the policy keeps each one close to its text. */
.page-entry .prose h2 { line-height: 1.5; }
.prose-policy > * + * { margin-top: 10px; }
.prose-policy h2 { margin-top: 44px; }
.prose-policy > .policy-updated { margin-top: 32px; }
.prose .standalone-link { font-family: var(--ui); font-size: 0.875rem; font-weight: 500; line-height: 1.5; }
.prose .standalone-link a { text-decoration: none; }
.prose .standalone-link a:hover { text-decoration: underline; }
.prose p.photo-block { line-height: 0; }
.prose figcaption { margin-top: 10px; font-size: 0.8125rem; line-height: 1.5; color: var(--muted); text-align: center; }
/* Exactly two photos in a row sit side by side; three or more keep the full column each. */
.prose .photo-block:not(.photo-block + *):has(+ .photo-block):not(:has(+ .photo-block + .photo-block)) { float: left; width: calc(50% - 6px); margin-top: 30px; }
.prose .photo-block:not(.photo-block + *):has(+ .photo-block):not(:has(+ .photo-block + .photo-block)) + .photo-block { width: calc(50% - 6px); margin: 30px 0 30px auto; }
.prose .photo-block:has(+ .photo-block) img, .prose .photo-block + .photo-block img { width: 100%; }
.prose .photo-block + .photo-block + * { clear: both; }
/* Two or more photos in one paragraph sit side by side, as the post mock shows. */
.prose p:has(> img + img) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-block: 30px; line-height: 0; }
.prose p:has(> img + img) img { width: 100%; height: 100%; aspect-ratio: 4 / 5; object-fit: cover; }
.prose figure.embed iframe { display: block; width: 100%; aspect-ratio: 16 / 9; height: auto; border: 0; border-radius: var(--radius); }
.prose hr { border: 0; border-top: 1px solid var(--line); margin-block: 40px; }
.prose code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.875em; padding: 1px 5px; border-radius: 4px; background: var(--slot); }
.prose pre { overflow-x: auto; padding: 16px 18px; border-radius: 6px; background: var(--slot); font-size: 0.875rem; line-height: 1.6; }
.prose pre code { padding: 0; background: none; font-size: inherit; }
.prose table { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
.prose th, .prose td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.prose th { font-weight: 600; }
.prose strong { font-weight: 700; }

/* 404. */
.not-found { display: flex; flex-direction: column; gap: 14px; padding: 40px 0; }
/* Its heading has the frame's own line height, unlike a list's title. */
.not-found .list-title { line-height: 1.5; letter-spacing: 0; }
.not-found-code { font-size: 0.875rem; color: var(--muted); }
.not-found-text { max-width: 480px; font-size: 1.0625rem; color: var(--secondary); }
.not-found-links { display: flex; flex-wrap: wrap; gap: 8px 20px; margin-top: 8px; font-weight: 500; color: var(--accent-text); }

/* Comments, the contact form and the support button, as in PostComments and MinimalContact: Charter
   for headings and comment text, Plex for the rest, rounded fields and a pill button. */
${formsCss}
/* The cookie notice, as in MinimalCookies: a rounded card with two pill buttons. */
${privacyCss}
.cookie-notice, .cookie-change {
  --cookie-bg: var(--field-bg); --cookie-text: var(--text); --cookie-border: var(--chip-line); --cookie-radius: 14px; --cookie-shadow: 0 12px 32px rgba(0,0,0,.12); --cookie-font: var(--ui);
  --cookie-button-bg: var(--invert-bg); --cookie-button-text: var(--invert-text); --cookie-button-radius: 22px; --cookie-button-weight: 500;
  --cookie-link: var(--accent-text); --cookie-change-gap: 11px;
}
.comments, .comment-form, .contact-form, .support, .newsletter {
  --form-text: var(--text); --form-muted: var(--muted); --form-line: var(--line);
  --form-field-bg: var(--field-bg); --form-field-border: var(--field-line); --form-radius: 8px;
  --form-button-bg: var(--invert-bg); --form-button-text: var(--invert-text); --form-button-radius: 22px;
  --form-badge-bg: var(--invert-bg); --form-badge-text: var(--invert-text);
  --form-title-font: var(--title); --form-body-font: var(--reading); --form-ui-font: var(--ui);
}
.contact-form { --form-gap: 16px; margin-top: 36px; }
/* The post mock's comments: a small capital label, ruled comments and replies set in by 20px. */
.post-comments { margin-top: 56px; }
.comments { gap: 0; }
/* The list carries the space above the pill, so the pill sits close to the heading while phones keep the list folded. */
.comment-list:has(~ .comment-form-box) { margin-bottom: 15px; }
.comment-pill { margin-top: 1px; }
.comment-form { margin-top: 9px; }
.comments-title { margin: 0 0 16px; font-family: var(--ui); font-size: 0.8125rem; font-weight: 600; line-height: 1.5; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.comment { padding: 16px 0; }
.comment-replies > .comment { margin-left: 20px; padding-left: 20px; border-top: 1px solid var(--line); }

/* Header menu on the left or right: a side column beside main on wide screens. */
@media (min-width: 900px) {
  :is([data-menu="left"], [data-menu="right"]) .frame { flex-direction: row; align-items: flex-start; gap: 48px; width: 100%; max-width: var(--wide); margin: 0 auto; padding: 40px var(--gutter) 0; }
  [data-menu="right"] .frame { flex-direction: row-reverse; }
  :is([data-menu="left"], [data-menu="right"]) .site-header { flex: 0 0 180px; margin: 0; padding: 0; flex-direction: column; align-items: flex-start; flex-wrap: nowrap; gap: 28px; position: sticky; top: 40px; }
  :is([data-menu="left"], [data-menu="right"]) .menu-desktop > ul { flex-direction: column; gap: 10px; }
  :is([data-menu="left"], [data-menu="right"]) .menu-desktop .has-children > ul { display: flex; position: static; min-width: 0; margin: 10px 0 0; padding: 0 0 0 14px; border: 0; gap: 10px; background: none; }
  :is([data-menu="left"], [data-menu="right"]) .menu-desktop .has-children > ul::before { content: none; }
  :is([data-menu="left"], [data-menu="right"]) main { flex: 1 1 0; min-width: 0; max-width: 680px; margin: 0; padding: 0 0 80px; }
  :is([data-menu="left"], [data-menu="right"]) :is(.layout-wide, .view-entry) main { max-width: none; }
  :is([data-menu="left"], [data-menu="right"]) .col { margin-inline: 0; }
  :is([data-menu="left"], [data-menu="right"]) .site-footer { max-width: var(--wide); }
}

@media (max-width: 899px) {
  .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .masonry { column-count: 2; }
}

/* Phones: the header menu folds into the Menu button, and small links grow to 44px targets. */
@media (max-width: 640px) {
  :root { --gutter: 20px; }
  .site-header { position: relative; z-index: 10; padding-top: 20px; flex-wrap: nowrap; }
  .menu-desktop { display: none; }
  .menu-phone { display: block; }
  main { padding: 48px var(--gutter) 80px; }
  .stack { gap: 48px; }
  .site-mark { overflow: visible; }
  .site-footer { padding: 24px var(--gutter) 32px; }
  .site-mark, .project-name, .standalone-link a, .site-footer a, .tags a, .not-found-links a, .more-link, .project-link, .pager a { position: relative; }
  .post-nav a { min-height: 44px; }
  .dated-row a::after, .site-mark::after, .project-name::after, .standalone-link a::after, .site-footer a::after, .tags a::after, .not-found-links a::after, .more-link::after, .project-link::after, .pager a::after { content: ""; position: absolute; left: -4px; right: -4px; top: 50%; height: 44px; transform: translateY(-50%); }
  .dated-row { position: relative; grid-template-columns: 64px minmax(0, 1fr); }
  .dated-list-long .dated-row { grid-template-columns: 104px minmax(0, 1fr); }
  .pager-number, .pager-gap { width: 44px; height: 44px; border-radius: 22px; }
  .entry-title { font-size: 2rem; }
  .view-entry main { padding-top: 48px; }
}

@media (max-width: 560px) {
  .cards, .cards-2 { grid-template-columns: minmax(0, 1fr); }
  .masonry { column-count: 1; }
  .dated-list-long .dated-row { grid-template-columns: minmax(0, 1fr); gap: 0; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; transition: none !important; animation: none !important; }
}
`;
