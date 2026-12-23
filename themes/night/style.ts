// Night's stylesheet. Dark only, so it ignores data-mode. Font sizes are in rem so the text size
// setting scales them from the root; --accent and the two font variables come from Style settings.

import { formsCss } from "../shared/forms-style";
import { privacyCss } from "../shared/privacy";

export const css = String.raw`
@font-face{font-family:"Playfair Display";font-style:normal;font-weight:700;font-display:swap;src:asset(playfair-700) format("woff2")}
@font-face{font-family:"Playfair Display";font-style:italic;font-weight:400;font-display:swap;src:asset(playfair-400-italic) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-style:normal;font-weight:400;font-display:swap;src:asset(plex-sans-400) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-style:normal;font-weight:500;font-display:swap;src:asset(plex-sans-500) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-style:normal;font-weight:600;font-display:swap;src:asset(plex-sans-600) format("woff2")}

:root{
  --bg:#0E1220;--text:#F1F2F6;--muted:#A3A9BC;--body:#DADDE6;--line:#262C42;--card:#161B2E;--slot:#1F2540;--field:#3A4160;
  --accent-color:var(--accent,#F97362);
  --heading:var(--font-heading,"Playfair Display"),Georgia,serif;
  --sans:var(--font-body,"IBM Plex Sans"),system-ui,sans-serif;
  --photo-radius:0px;
  color-scheme:dark;
}
html{font-size:100%;background:var(--bg)}
html[data-text-size="small"]{font-size:93.75%}
html[data-text-size="large"]{font-size:112.5%}
html[data-rounded]{--photo-radius:10px}
body{margin:0;background:var(--bg);color:var(--text);font-family:var(--sans);font-size:.9375rem;line-height:1.55}
a{color:inherit;text-decoration:none}
a:focus-visible,summary:focus-visible{outline:2px solid var(--text);outline-offset:3px}
ul,ol{list-style:none;margin:0;padding:0}
img{display:block;max-width:100%;height:auto}
a:hover .t{text-decoration:underline;text-underline-offset:4px}
.visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip-link{position:absolute;left:16px;top:-100px;z-index:100;padding:10px 16px;background:var(--text);color:var(--bg);font-weight:600}
.skip-link:focus{top:16px}

/* Frame */
.site{min-height:100vh;display:flex;flex-direction:column}
.site-header{border-bottom:1px solid var(--line)}
.header-bar{max-width:1200px;margin:0 auto;padding:22px 32px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px}
.brand{font-family:var(--heading);font-size:1.625rem;font-weight:700}
.main-nav>ul{display:flex;flex-wrap:wrap;gap:8px 28px;font-size:.875rem;color:var(--muted)}
.main-nav a{padding:6px 0}
.main-nav .has-children>ul a{display:inline-block}
.main-nav a:hover{color:var(--text)}
.main-nav a[aria-current]{color:var(--text);box-shadow:inset 0 -2px 0 var(--accent-color)}
.main-nav .has-children{position:relative}
.main-nav .has-children>a::after{content:" ▾" / "";font-size:.75em}
.main-nav .has-children>ul{display:none;position:absolute;z-index:20;top:100%;left:-16px;min-width:200px;padding:8px 16px;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:8px}
.main-nav .has-children:hover>ul,.main-nav .has-children:focus-within>ul{display:flex}
.phone-menu{display:none}
.phone-menu>summary{list-style:none;min-height:44px;display:inline-flex;align-items:center;gap:8px;font-size:.875rem;cursor:pointer}
.phone-menu>summary::-webkit-details-marker{display:none}
.phone-menu .icon-close,.phone-menu .label-close,.phone-menu[open] .icon-open,.phone-menu[open] .label-open{display:none}
.phone-menu[open] .icon-close,.phone-menu[open] .label-close{display:inline}
.phone-menu[open]>summary{font-size:.9375rem;position:fixed;z-index:51;top:18px;right:20px}
.phone-panel{position:fixed;inset:0;z-index:50;overflow-y:auto;box-sizing:border-box;padding:18px 20px 40px;background:var(--bg);display:flex;flex-direction:column}
.phone-panel-label{min-height:44px;display:flex;align-items:center;font-size:.875rem;color:var(--muted)}
.phone-nav{padding-top:42px}
.phone-list{border-top:1px solid var(--line)}
.phone-list a{display:flex;align-items:center;justify-content:space-between;min-height:65px;box-sizing:border-box;border-bottom:1px solid var(--line);font-family:var(--heading);font-size:1.875rem;font-weight:700}
.phone-list a::after{content:"→" / "";font-family:var(--sans);font-size:1rem;font-weight:600;color:var(--accent-color)}
.phone-list ul a{min-height:52px;padding-left:20px;font-size:1.25rem}
/* The 44px links overlap the space around their row, so the text sits where the mock has it. */
.phone-extras{display:flex;flex-wrap:wrap;gap:0 20px;margin-top:calc(32px - (44px - 1.55em) / 2);font-size:.875rem;color:var(--muted)}
.phone-extra{display:flex;flex-wrap:wrap;gap:0 20px}
.phone-extra a{min-height:44px;display:inline-flex;align-items:center}
.site-footer{border-top:1px solid var(--line)}
.footer-bar{max-width:1200px;margin:0 auto;padding:28px 32px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:.8125rem;color:var(--muted)}
.footer-links{display:flex;flex-wrap:wrap;gap:6px 20px}
.footer-links ul{display:flex;flex-wrap:wrap;gap:6px 20px}
.footer-links a:hover{color:var(--text)}

/* Main areas */
.main{flex:1;width:100%;max-width:1200px;box-sizing:border-box;margin:0 auto;padding:56px 32px 96px;display:flex;flex-direction:column;gap:40px}
.main-home{padding:40px 32px 80px;gap:56px}
.main-list{padding:48px 32px 80px;gap:32px}
.main-post{max-width:none;padding:0 0 80px}
.main-full{max-width:none}

/* Shared pieces */
.kicker{align-self:flex-start;font-size:.75rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--accent-color)}
.meta{font-size:.8125rem;color:var(--muted)}
.excerpt{color:var(--muted)}
.card-title{font-family:var(--heading);font-weight:700;line-height:1.2}
.empty{margin:0;color:var(--muted)}
.updated{margin:0;font-size:.8125rem;color:var(--muted)}
.pill-list{display:flex;flex-wrap:wrap;gap:8px}
.pill{display:inline-block;padding:6px 12px;border:1px solid var(--line);border-radius:16px;font-size:.8125rem;color:var(--muted)}
.pill:hover{color:var(--text);border-color:var(--muted)}
.status{font-size:.75rem;color:var(--accent-color)}
.pagination{display:flex;justify-content:space-between;align-items:center;gap:16px;font-size:.875rem}
.pagination-count-first{padding-top:20px;border-top:1px solid var(--line)}
.pagination-links{display:flex;gap:24px}
.pagination a{color:var(--accent-color);font-weight:500}
.pagination-count-first a{font-weight:600}
.pagination a[rel="prev"]{color:var(--muted);font-weight:400}
.pagination-count{color:var(--muted)}

/* Home */
.home-intro{margin:0;max-width:760px;font-size:1.3125rem;line-height:1.6;color:var(--body)}
.lead{display:flex;flex-direction:column;gap:20px}
.label-heading{margin:0;font-family:var(--heading);font-size:.9375rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.overlay-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.overlay-card{position:relative;height:420px;border-radius:10px;overflow:hidden;background:var(--slot)}
.overlay-card>a{display:block;height:100%}
.overlay-card img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.overlay-text{position:absolute;left:0;right:0;bottom:0;padding:80px 24px 24px;display:flex;flex-direction:column;gap:8px;background:linear-gradient(180deg,rgba(14,18,32,0) 0%,rgba(14,18,32,.92) 70%)}
.overlay-card .card-title{font-size:1.5rem}
.overlay-card.text-card .overlay-text{top:0;justify-content:flex-end;padding:24px;background:none}
.home-split{display:flex;flex-wrap:wrap;gap:56px}
.home-column{flex:999 1 560px;min-width:0;display:flex;flex-direction:column;gap:48px}
.recent,.home-page{display:flex;flex-direction:column;gap:4px}
.rule-heading{margin:0 0 12px;font-family:var(--heading);font-size:1.75rem;font-weight:700;border-left:3px solid var(--accent-color);padding-left:14px}
.more-link{align-self:flex-start;margin-top:12px;font-weight:600;color:var(--accent-color)}
.home-aside{flex:1 1 280px;display:flex;flex-direction:column;gap:36px}
.aside-heading{margin:0 0 8px;font-family:var(--heading);font-size:1.375rem;font-weight:700}
.home-aside .pill-list{margin-top:14px}
.aside-projects li{display:flex;flex-direction:column;gap:2px;padding:14px 0;border-top:1px solid var(--line)}
.aside-project{font-weight:600}
a.aside-project:hover{text-decoration:underline;text-underline-offset:4px}
.aside-projects li>span:not(.aside-project){font-size:.875rem;color:var(--muted)}

/* Rows with thumbnails */
.thumb-list{display:flex;flex-direction:column;border-bottom:1px solid var(--line)}
.thumb-row>a{display:grid;grid-template-columns:160px minmax(0,1fr);gap:20px;align-items:center;padding:16px 0;border-top:1px solid var(--line)}
.thumb-row>a.no-image{grid-template-columns:minmax(0,1fr)}
.thumb img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:8px}
.row-text{display:flex;flex-direction:column;gap:6px}
.row-title{font-family:var(--heading);font-size:1.3125rem;font-weight:700;line-height:1.25}
.tag-list .row-title{line-height:1.55}
.home-thumbs{border-bottom:0}
.home-thumbs .thumb-row>a{grid-template-columns:220px minmax(0,1fr);gap:24px;padding:20px 0}
.home-thumbs .thumb-row>a.no-image{grid-template-columns:minmax(0,1fr)}
.home-thumbs .thumb img{aspect-ratio:4/3}
.home-thumbs .row-text{gap:8px}
.home-thumbs .row-title{font-size:1.375rem}

/* Cards under a photo */
.list-intro{display:flex;flex-direction:column;gap:8px}
.list-title{margin:0;font-family:var(--heading);font-size:2.75rem;font-weight:700}
.list-count{margin:0;color:var(--muted)}
.card-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px}
.grid-card>a{display:flex;flex-direction:column;gap:10px;height:100%;box-sizing:border-box;padding:14px 14px 20px;border-radius:12px;background:var(--card)}
.grid-card.text-card>a{padding:20px}
.card-photo img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:8px}
.grid-card .card-title{font-size:1.3125rem;line-height:1.25}

/* Projects */
.project-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:28px}
.project-card{padding:20px;border-radius:12px;background:var(--card);display:flex;flex-direction:column;gap:12px}
.project-icon img{width:64px;height:64px;object-fit:cover;border-radius:14px}
.project-head{display:flex;justify-content:space-between;gap:12px}
.project-name{font-family:var(--heading);font-size:1.375rem;font-weight:700}
a.project-name:hover{text-decoration:underline;text-underline-offset:4px}
.one-line{color:var(--muted)}
.project-links{display:flex;flex-wrap:wrap;gap:16px;font-size:.875rem}
.project-links a{text-decoration:underline;text-underline-offset:3px}
.project-intro .status{align-self:flex-start}

/* Pages */
.page-intro{display:flex;flex-direction:column;gap:12px}
.page-title{margin:0;font-family:var(--heading);font-size:3rem;font-weight:700;line-height:1.1}
.page-lead{margin:0;color:var(--muted)}
.page-layout{display:flex;flex-wrap:wrap;gap:56px;align-items:flex-start;max-width:1120px}
.page-portrait{flex:0 0 280px}
.page-portrait img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:var(--photo-radius)}
.page-body{flex:1 1 360px;max-width:760px;display:flex;flex-direction:column;gap:24px}
.width-wide .page-body{max-width:1120px}
.width-full{max-width:none}
.width-full .page-body{max-width:none}

/* Posts */
.post{display:flex;flex-direction:column;gap:40px}
.post-hero{position:relative;height:560px;background:var(--slot)}
.post-hero>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.post-hero-text{position:absolute;left:0;right:0;bottom:0;padding:140px 32px 48px;background:linear-gradient(180deg,rgba(14,18,32,0) 0%,rgba(14,18,32,.95) 75%)}
.post-hero-inner,.post-head{max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
.post-head{width:100%;padding-top:56px}
.post-title{margin:0;font-family:var(--heading);font-size:3.375rem;font-weight:700;line-height:1.1}
.post-subtitle{margin:0;font-size:1.3125rem;color:var(--body)}
.post-meta{margin:0;color:var(--muted)}
.post-column{width:100%;max-width:760px;box-sizing:border-box;margin:0 auto;padding:0 32px;display:flex;flex-direction:column;gap:24px}
.post-cover{margin:0}
.post-cover img{width:100%;border-radius:var(--photo-radius)}
.standfirst{margin:0;font-size:1.3125rem;line-height:1.75;color:var(--text)}
.post-tags{padding-top:24px;border-top:1px solid var(--line)}
.post-nav{display:flex;justify-content:space-between;gap:16px;padding-top:24px;border-top:1px solid var(--line);font-size:.875rem}
.post-nav a{display:flex;flex-direction:column;min-height:44px}
.post-nav a:hover strong{color:var(--accent-color)}
.post-nav-label{color:var(--muted)}
.post-nav-newer{margin-left:auto;text-align:right}

/* Body text from Markdown */
.prose{display:flex;flex-direction:column;gap:24px;min-width:0}
.prose>*{margin:0}
.prose p,.prose ul,.prose ol{font-size:1.125rem;line-height:1.75;color:var(--body)}
.prose ul{list-style:disc;padding-left:22px}
.prose ol{list-style:decimal;padding-left:22px}
.prose li+li{margin-top:6px}
.prose h2{margin-top:16px;font-family:var(--heading);font-size:1.875rem;font-weight:700}
.page-body .prose h2{margin-top:0;font-size:1.625rem}
/* The policy keeps each heading close to its text. */
.prose-policy{gap:10px}
.page-body .prose-policy>:is(h2,.policy-updated){margin-top:22px}
.prose-policy>.policy-updated{line-height:1.55}
.prose .standalone-link{align-self:flex-start;font-size:.9375rem;line-height:1.55}
.prose .standalone-link a{padding-bottom:2px;border-bottom:1px solid currentColor;text-decoration:none}
.prose h3{margin-top:8px;font-family:var(--heading);font-size:1.5rem;font-weight:700;line-height:1.25}
.prose h4{font-size:1.125rem;font-weight:600}
.prose a{color:var(--accent-color);text-decoration:underline;text-underline-offset:3px}
.prose strong{color:var(--text);font-weight:600}
.prose blockquote{margin:12px 0;padding:4px 0 4px 22px;border-left:3px solid var(--accent-color);font-family:var(--heading);font-size:1.75rem;line-height:1.35;font-style:italic}
.prose blockquote p{margin:0;font:inherit;color:var(--text)}
.prose img{width:100%;border-radius:10px}
.prose figure{margin:12px 0}
.prose figcaption{margin-top:10px;font-size:.8125rem;color:var(--muted)}
.prose iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:10px}
.prose pre{overflow-x:auto;padding:16px;border-radius:8px;background:var(--card);font-size:.875rem;line-height:1.6}
.prose code{font-size:.9em}
.prose hr{width:100%;border:0;border-top:1px solid var(--line)}
.prose table{border-collapse:collapse;font-size:.9375rem}
.prose th,.prose td{padding:8px 12px;border-bottom:1px solid var(--line);text-align:left}

/* 404 */
.not-found{padding:80px 0;display:flex;flex-direction:column;gap:20px}
.eyebrow{margin:0;font-size:.75rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.not-found-text{margin:0;max-width:520px;font-size:1.125rem;line-height:1.75;color:var(--body)}
.not-found-links{display:flex;flex-wrap:wrap;gap:10px 28px;color:var(--accent-color)}

/* Comments, the contact form and the support button: Playfair headings over Plex, card-coloured
   fields and an accent pill, as in PostCommentsNight and NightContact. */
${formsCss}
/* The cookie notice, as in NightCookies: a raised navy card with two light buttons. */
${privacyCss}
.cookie-notice,.cookie-change{
  --cookie-bg:#1A2036;--cookie-text:var(--text);--cookie-border:#3A4262;--cookie-radius:10px;--cookie-font:var(--sans);
  --cookie-button-bg:var(--text);--cookie-button-text:var(--bg);--cookie-button-radius:8px;--cookie-button-weight:600;
  --cookie-link:var(--accent-color);--cookie-change-gap:0px;
}
.comments,.comment-form,.contact-form,.support,.newsletter{
  --form-text:var(--text);--form-muted:var(--muted);--form-line:var(--line);
  --form-field-bg:var(--card);--form-field-border:var(--field);--form-radius:8px;--form-field-height:46px;
  --form-button-bg:var(--accent-color);--form-button-text:var(--bg);--form-button-radius:23px;
  --form-badge-bg:var(--accent-color);--form-badge-text:var(--bg);
  --form-title-font:var(--heading);--form-body-font:var(--sans);--form-ui-font:var(--sans);
  --form-success:#5EC2B7;--form-error:#F97362;
}
.comments{margin-top:16px}
.comment-body{color:var(--body)}
.contact-form{--form-gap:18px;--form-button-height:46px;--form-button-padding:24px;max-width:760px}
.contact-form .form-field{gap:8px;font-size:.9333em}
.contact-form .field-label{font-size:1em;font-weight:500}
.contact-form .form-field input,.contact-form .form-field textarea{padding-inline:14px}
.contact-form .form-actions{gap:16px}

/* Side menus: the header becomes a column beside the page on wide screens. */
@media (min-width:960px){
  [data-menu="left"] .site,[data-menu="right"] .site{display:grid;grid-template-columns:260px minmax(0,1fr);grid-template-rows:1fr auto}
  [data-menu="right"] .site{grid-template-columns:minmax(0,1fr) 260px}
  [data-menu="left"] .site-header,[data-menu="right"] .site-header{grid-row:1 / span 2;border-bottom:0}
  [data-menu="left"] .site-header{grid-column:1;border-right:1px solid var(--line)}
  [data-menu="right"] .site-header{grid-column:2;border-left:1px solid var(--line)}
  [data-menu="left"] .main,[data-menu="left"] .site-footer{grid-column:2}
  [data-menu="right"] .main,[data-menu="right"] .site-footer{grid-column:1}
  [data-menu="left"] .main,[data-menu="right"] .main{grid-row:1}
  [data-menu="left"] .site-footer,[data-menu="right"] .site-footer{grid-row:2}
  [data-menu="left"] .header-bar,[data-menu="right"] .header-bar{position:sticky;top:0;max-width:none;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:32px;padding:32px 28px}
  [data-menu="left"] .main-nav>ul,[data-menu="right"] .main-nav>ul{flex-direction:column;gap:4px;font-size:.9375rem}
  [data-menu="left"] .main-nav .has-children>ul,[data-menu="right"] .main-nav .has-children>ul{display:flex;position:static;min-width:0;padding:2px 0 2px 16px;background:none;border:0}
  [data-menu="left"] .main-nav .has-children>a::after,[data-menu="right"] .main-nav .has-children>a::after{content:none}
}

@media (max-width:1023px){
  .card-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}

/* Phones */
@media (max-width:759px){
  .header-bar{flex-wrap:nowrap;padding:18px 20px}
  .brand{font-size:1.375rem}
  .main-nav{display:none}
  .phone-menu{display:block}
  .main,.main-home,.main-list{padding:24px 20px 56px;gap:36px}
  .main-post{padding:0 0 64px}
  /* The first card opens the page on a phone; the heading stays for screen readers. */
  .label-heading{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  .overlay-cards{grid-template-columns:minmax(0,1fr);gap:16px}
  .overlay-card{height:360px}
  .overlay-card:nth-child(n+3){display:none}
  .overlay-text{padding:60px 18px 18px;gap:6px}
  .overlay-card .card-title{font-size:1.375rem}
  .overlay-card .meta{display:none}
  .rule-heading{font-size:1.5rem;padding-left:12px;margin-bottom:2px}
  .thumb-row>a,.home-thumbs .thumb-row>a{grid-template-columns:96px minmax(0,1fr);gap:14px;padding:14px 0}
  .thumb img,.home-thumbs .thumb img{aspect-ratio:1/1}
  .row-text,.home-thumbs .row-text{gap:4px}
  .row-title,.home-thumbs .row-title{font-size:1.0625rem;line-height:1.3}
  .home-thumbs .excerpt,.home-thumbs .meta{display:none}
  .pill{min-height:44px;display:inline-flex;align-items:center}
  /* Small links keep their place in the text; the area around each grows to 44px. */
  .brand,.project-links a,.footer-links a,.more-link,.pagination a,.not-found-links a,.standalone-link a{position:relative}
  .brand::after,.project-links a::after,.footer-links a::after,.more-link::after,.pagination a::after,.not-found-links a::after,.standalone-link a::after{content:"";position:absolute;left:-4px;right:-4px;top:50%;height:44px;transform:translateY(-50%)}
  .pill{padding:0 14px;border-radius:22px}
  .card-grid,.project-grid{grid-template-columns:minmax(0,1fr)}
  .list-title{font-size:2.25rem;line-height:1.1}
  .page-title{font-size:2.25rem}
  .page-portrait{flex-basis:100%}
  .post{gap:22px}
  .post-hero{height:auto;display:flex;flex-direction:column-reverse;gap:22px;padding:32px 20px 0;background:none}
  .post-hero>img{position:static;height:auto;aspect-ratio:4/3}
  .post-hero-text{position:static;padding:0;background:none}
  .post-hero-inner,.post-head{gap:22px}
  .post-head{padding-top:32px}
  .post-title{font-size:2.125rem}
  .post-meta{font-size:.8125rem}
  .post-column{padding:0 20px;gap:22px}
  .prose blockquote{margin:4px 0;padding:0 0 0 16px;font-family:var(--sans);font-size:1.375rem;line-height:1.4}
}
`;
