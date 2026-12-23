// Iki's one stylesheet, built from docs/design/themes/Iki*.dc.html. Light only, so data-mode is
// ignored. Headings and reading text follow the Style fonts (--font-heading, --font-body); labels,
// menus and dates stay in Jost as in every mock. Phones start at 720px and below.

import type { ThemeAsset } from "../../src/render/types";
import { formsCss } from "../shared/forms-style";
import { privacyCss } from "../shared/privacy";

const font = (file: string): ThemeAsset => ({ source: `/_kaku/fonts/${file}.woff2`, contentType: "font/woff2" });

export const assets: Record<string, ThemeAsset> = {
  "bodoni-400": font("bodoni-moda-latin-400-normal"),
  "bodoni-400-italic": font("bodoni-moda-latin-400-italic"),
  "jost-400": font("jost-latin-400-normal"),
  "jost-400-italic": font("jost-latin-400-italic"),
  "jost-500": font("jost-latin-500-normal"),
  "lora-400": font("lora-latin-400-normal"),
  "lora-400-italic": font("lora-latin-400-italic"),
};

export const css = String.raw`
@font-face{font-family:"Bodoni Moda";font-style:normal;font-weight:400;font-display:swap;src:asset(bodoni-400) format("woff2")}
@font-face{font-family:"Bodoni Moda";font-style:italic;font-weight:400;font-display:swap;src:asset(bodoni-400-italic) format("woff2")}
@font-face{font-family:"Jost";font-style:normal;font-weight:400;font-display:swap;src:asset(jost-400) format("woff2")}
@font-face{font-family:"Jost";font-style:italic;font-weight:400;font-display:swap;src:asset(jost-400-italic) format("woff2")}
@font-face{font-family:"Jost";font-style:normal;font-weight:500;font-display:swap;src:asset(jost-500) format("woff2")}
@font-face{font-family:"Lora";font-style:normal;font-weight:400;font-display:swap;src:asset(lora-400) format("woff2")}
@font-face{font-family:"Lora";font-style:italic;font-weight:400;font-display:swap;src:asset(lora-400-italic) format("woff2")}

:root{
--iki-bg:#FAF8F5;--iki-ink:#1A1A1A;--iki-muted:#6F6962;--iki-line:#E4DFD8;--iki-slot:#ECE7E0;
--iki-footer-text:#EDE8E1;--iki-footer-muted:#B9B2A8;
--iki-accent:var(--accent,#A8432B);
--iki-heading:var(--font-heading,"Bodoni Moda"),"Bodoni Moda",Didot,Georgia,serif;
--iki-body:var(--font-body,"Lora"),"Lora",Georgia,serif;
--iki-ui:"Jost",system-ui,sans-serif;
--iki-scale:1;--iki-radius:0px;
/* Pulls a 44px link back to the height of its line of text, so it keeps the size a finger needs and
   the mock's spacing. The em is that of the element that uses it. */
--iki-tap:calc((1.55em - 44px) / 2);
color-scheme:light;
}
[data-text-size=small]{--iki-scale:0.9}
[data-text-size=large]{--iki-scale:1.12}
[data-rounded]{--iki-radius:6px}

*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--iki-bg);color:var(--iki-ink);font-family:var(--iki-ui);font-size:calc(15px * var(--iki-scale));line-height:1.55}
a{color:inherit;text-decoration:none}
ul,ol{list-style:none;margin:0;padding:0}
img{max-width:100%;height:auto}
a:hover .t,a.t:hover{text-decoration:underline;text-underline-offset:5px;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--iki-ink);outline-offset:3px}
.visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip-link{position:absolute;left:16px;top:-120px;z-index:40;padding:12px 18px;background:var(--iki-ink);color:var(--iki-bg)}
.skip-link:focus{top:16px}
.skip-link:focus-visible{outline-color:var(--iki-accent)}

.site{min-height:100vh;display:flex;flex-direction:column}
.main{flex:1;width:100%;max-width:1240px;margin:0 auto;padding:64px 40px 96px}
.is-home .main{padding-top:56px}
.is-post .main{max-width:none;padding:64px 0 96px}

/* Masthead and header menu */
.masthead{border-bottom:1px solid var(--iki-line)}
.masthead-inner{max-width:1240px;margin:0 auto;padding:28px 40px 18px;display:flex;flex-direction:column;align-items:center;gap:16px}
.site-name{font-family:var(--iki-heading);font-size:40px;letter-spacing:0.06em;text-transform:uppercase;text-align:center}
.menu-wide>ul{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 36px;font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase;color:var(--iki-muted)}
.menu-wide a{display:inline-block;margin:-4px 0;padding:4px 0}
.menu-wide a:hover,.menu-wide a[aria-current]{color:var(--iki-ink)}
.menu-wide li{position:relative}
.menu-wide li>ul{display:none;position:absolute;top:100%;left:-18px;z-index:10;min-width:200px;padding:12px 18px;flex-direction:column;gap:8px;background:var(--iki-bg);border:1px solid var(--iki-line)}
.menu-wide li:hover>ul,.menu-wide li:focus-within>ul{display:flex}

/* Phone menu: a <details> button that opens a full-screen panel */
.menu-phone{display:none}
.menu-phone>summary{list-style:none;cursor:pointer;min-width:44px;min-height:44px;display:flex;align-items:center}
.menu-phone>summary::-webkit-details-marker{display:none}
.menu-open{display:flex}
.menu-close{display:none;align-items:center;gap:8px}
.menu-phone[open]>summary{position:fixed;top:18px;right:20px;z-index:31}
.menu-phone[open] .menu-open{display:none}
.menu-phone[open] .menu-close{display:inline-flex}
.menu-panel{position:fixed;inset:0;z-index:30;overflow-y:auto;padding:18px 20px 40px;background:var(--iki-bg);color:var(--iki-ink)}
.menu-panel-label{margin:0;min-height:44px;display:flex;align-items:center;font-size:14px;color:var(--iki-muted)}
.menu-panel nav{padding-top:42px}
.menu-panel-list{border-top:1px solid var(--iki-line)}
.menu-panel-list>li>a{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:65px;border-bottom:1px solid var(--iki-line);font-family:var(--iki-heading);font-size:34px}
.menu-panel-list>li>a::after{content:"→";content:"→"/"";font-family:var(--iki-ui);font-size:16px;color:var(--iki-accent)}
.menu-panel-list li>ul a{display:flex;align-items:center;min-height:48px;padding-left:20px;border-bottom:1px solid var(--iki-line);font-family:var(--iki-heading);font-size:22px}
.menu-panel-list a[aria-current]{color:var(--iki-accent)}
.menu-panel-extra{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:32px;font-size:14px;color:var(--iki-muted)}
.menu-panel-extra a{display:flex;align-items:center;min-height:44px;margin-block:var(--iki-tap)}

/* Footer band */
.site-footer{background:var(--iki-ink);color:var(--iki-footer-text)}
.site-footer :focus-visible{outline-color:var(--iki-footer-text)}
.footer-inner{max-width:1320px;margin:0 auto;padding:32px 40px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;font-size:13px}
.footer-name{font-family:var(--iki-heading);font-size:20px;letter-spacing:0.06em;text-transform:uppercase}
.footer-links{display:flex;flex-wrap:wrap;gap:6px 22px}
.footer-links ul{display:flex;flex-wrap:wrap;gap:6px 22px;font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.footer-links a:hover{text-decoration:underline;text-underline-offset:4px}
.footer-note{margin:0;color:var(--iki-footer-muted)}
.footer-note a:hover{color:var(--iki-footer-text)}

/* Shared pieces */
.kicker{font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase;color:var(--iki-accent)}
.kicker-muted{color:var(--iki-muted)}
p.kicker{margin:0}
.photo{display:block;width:100%;overflow:hidden;background:var(--iki-slot);border-radius:var(--iki-radius)}
.photo img{display:block;width:100%;height:100%;object-fit:cover}
.shape-1x1{aspect-ratio:1}
.shape-3x4{aspect-ratio:3/4}
.shape-4x5{aspect-ratio:4/5}
.shape-3x2{aspect-ratio:3/2}
.shape-4x3{aspect-ratio:4/3}
.shape-21x9{aspect-ratio:21/9}
.text-link{align-self:flex-start;font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase;border-bottom:1px solid var(--iki-ink);padding-bottom:4px}
.empty{margin:0;text-align:center;color:var(--iki-muted)}
.tags{display:flex;flex-wrap:wrap;gap:8px 22px;margin-top:40px;padding-top:20px;border-top:1px solid var(--iki-line);font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.tags a{display:inline-flex;align-items:center;min-height:32px;color:var(--iki-accent)}
.tags a:hover{text-decoration:underline;text-underline-offset:4px}

/* Home */
.home-blocks{display:flex;flex-direction:column;gap:88px}
.lead{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:56px;align-items:center}
.lead.no-photo{grid-template-columns:minmax(0,1fr);max-width:820px}
.lead-text{display:flex;flex-direction:column;gap:20px}
.lead-title{margin:0;font-family:var(--iki-heading);font-size:60px;line-height:1.05;font-weight:400}
.lead-excerpt{margin:0;font-family:var(--iki-body);font-size:calc(18px * var(--iki-scale));line-height:1.6;color:var(--iki-muted)}
.home-intro{padding:56px 0;border-top:1px solid var(--iki-line);border-bottom:1px solid var(--iki-line)}
.home-intro p{margin:0;max-width:900px;font-family:var(--iki-heading);font-size:34px;line-height:1.3;font-style:italic}
.home-intro.has-story{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:56px;align-items:center}
.intro-story{display:grid;grid-template-columns:160px minmax(0,1fr);gap:20px;align-items:center}
.intro-story.no-photo{grid-template-columns:minmax(0,1fr)}
.intro-story-text{display:flex;flex-direction:column;gap:8px}
.intro-story-title{font-family:var(--iki-heading);font-size:22px;line-height:1.3}
.block{display:flex;flex-direction:column;gap:28px}
.block-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding-bottom:12px;border-bottom:1px solid var(--iki-ink)}
.block-title{margin:0;font-family:var(--iki-heading);font-size:30px;font-weight:400}
.block-more{font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.block-more:hover{color:var(--iki-accent)}
.block .prose{max-width:680px}

/* Cards */
.cards{display:grid;gap:28px}
.cards-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.cards-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.listing .cards-3{row-gap:32px}
.cards-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.card{display:flex;flex-direction:column;gap:12px}
.listing .cards-3 .card{gap:10px}
.card-title{font-family:var(--iki-heading);font-size:22px;line-height:1.25}
.cards-2 .card-title{font-size:26px;line-height:1.55}
.card-summary{font-family:var(--iki-body);color:var(--iki-muted)}

/* Section and tag lists */
.listing{display:flex;flex-direction:column;gap:48px}
.is-stories .listing{gap:56px}
.list-head{display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center}
.is-stories .list-head{gap:10px}
.list-title{margin:0;font-family:var(--iki-heading);font-size:60px;line-height:1.05;font-weight:400}
.is-stories .list-title{font-size:64px;line-height:1.55}
.list-note{margin:0;color:var(--iki-muted)}
.rows{display:flex;flex-direction:column;gap:72px}
.row-link{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:48px;align-items:center}
.row.photo-right .row-link{grid-template-columns:minmax(0,5fr) minmax(0,7fr)}
.row.photo-right .row-photo{order:2}
.row.no-photo .row-link{grid-template-columns:minmax(0,1fr);max-width:760px;margin:0 auto}
.row-text{display:flex;flex-direction:column;gap:14px}
.row-title{font-family:var(--iki-heading);font-size:34px;line-height:1.15}
.row-date{font-size:13px;color:var(--iki-muted)}
.row-summary{font-family:var(--iki-body);font-size:calc(17px * var(--iki-scale));line-height:1.6;color:var(--iki-muted)}
.pagination{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-top:24px;border-top:1px solid var(--iki-line);font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.pagination-count{color:var(--iki-muted)}
.pagination-count-first{justify-content:center}
.pagination-count-first,.pagination-links{column-gap:28px}
.pagination-links{display:flex;flex-wrap:wrap}
.pagination a{display:flex;align-items:center;min-height:44px;margin-block:var(--iki-tap)}
.pagination a[rel=prev]{color:var(--iki-muted)}
.pagination a[rel=next]{color:var(--iki-accent)}
.is-tag .pagination{padding-top:0;border-top:0;font-size:14px;font-weight:400;letter-spacing:0;text-transform:none}
.is-tag .pagination a[rel=next]{font-weight:500}
.pagination a::before,.pagination a::after{white-space:pre}
.pagination a[rel=prev]::before{content:"← ";content:"← "/""}
.pagination a[rel=next]::after{content:" →";content:" →"/""}

/* Post */
.post-article{display:flex;flex-direction:column;gap:48px}
.post-head{max-width:860px;margin:0 auto;padding:0 40px;display:flex;flex-direction:column;align-items:center;gap:18px;text-align:center}
.post-title{margin:0;font-family:var(--iki-heading);font-size:68px;line-height:1.05;font-weight:400}
.standfirst{margin:0;max-width:680px;font-family:var(--iki-body);font-size:calc(19px * var(--iki-scale));line-height:1.6;color:var(--iki-muted)}
.byline{margin:0;font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase;color:var(--iki-muted)}
.cover-full{margin:0}
.cover-full .photo{border-radius:0}
.cover-inline{margin:0 0 26px}
.prose-column{width:100%;max-width:680px;margin:0 auto;padding:0 40px}
.more-stories{width:100%;max-width:1240px;margin:24px auto 0;padding:40px 40px 0;border-top:1px solid var(--iki-ink);display:flex;flex-direction:column;gap:28px}

/* Reading text, from the entry's Markdown */
.prose{font-family:var(--iki-body);font-size:calc(19px * var(--iki-scale));line-height:1.75;overflow-wrap:break-word}
.prose>*{margin:0 0 26px}
.prose>:last-child{margin-bottom:0}
/* The bundled Bodoni is about 3px wider at this size than the cut in the mock, whose gap is 10px. */
.prose-drop>p:first-child::first-letter{float:left;font-family:var(--iki-heading);font-size:76px;line-height:0.86;padding:6px 7px 0 0}
.prose h2{margin-top:44px;font-family:var(--iki-heading);font-size:30px;line-height:1.2;font-weight:400}
.prose h3{margin-top:36px;font-family:var(--iki-heading);font-size:24px;line-height:1.25;font-weight:400}
.prose h4{font-family:var(--iki-ui);font-size:13px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.prose a{color:var(--iki-accent);text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
.prose .standalone-link{font-family:var(--iki-ui);font-size:calc(15px * var(--iki-scale));line-height:1.55}
.prose .standalone-link a{display:inline-block;padding-bottom:2px;border-bottom:1px solid currentColor;text-decoration:none}
.prose ul{list-style:disc;padding-left:22px}
.prose ol{list-style:decimal;padding-left:22px}
.prose li+li{margin-top:6px}
.prose blockquote{margin:16px 0 42px;font-family:var(--iki-heading);font-size:30px;line-height:1.3;font-style:italic}
.prose blockquote::before{content:"“";content:"“"/"";display:block;margin-bottom:12px;font-size:72px;line-height:0.6;font-style:normal;color:var(--iki-accent)}
.prose blockquote p{margin:0}
.prose blockquote p+p{margin-top:16px}
/* A tall photo beside the quote before it, wider than the text column. The width allows for a side menu. */
.post-article .prose>.beside{--beside-width:min(960px,calc(100vw - var(--iki-side-menu,0px) - 80px));display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:48px;align-items:center;width:var(--beside-width);margin:48px calc((100% - var(--beside-width)) / 2)}
.post-article .prose>.beside:last-child{margin-bottom:0}
.prose>.beside>*{margin:0}
.prose img{display:block;width:100%;height:auto;border-radius:var(--iki-radius)}
.prose figure{margin-left:0;margin-right:0}
.prose figcaption{margin-top:10px;font-family:var(--iki-ui);font-size:13px;color:var(--iki-muted)}
.prose .embed iframe{display:block;width:100%;aspect-ratio:16/9;border:0}
.prose pre{padding:16px 18px;overflow-x:auto;background:var(--iki-slot);font-size:15px;line-height:1.6;border-radius:var(--iki-radius)}
.prose code{font-size:0.88em}
.prose hr{border:0;border-top:1px solid var(--iki-line)}
.prose table{width:100%;border-collapse:collapse;font-family:var(--iki-ui);font-size:15px}
.prose th,.prose td{padding:8px 10px;border-bottom:1px solid var(--iki-line);text-align:left}

/* Pages and projects */
.page-article{display:flex;flex-direction:column;gap:48px}
.page-head{display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center}
.page-title{margin:0;font-family:var(--iki-heading);font-size:60px;line-height:1.05;font-weight:400}
.page-lede{margin:0;max-width:680px;color:var(--iki-muted)}
.page-body{display:flex;flex-wrap:wrap;align-items:flex-start;gap:56px;max-width:1120px}
.page-body.no-portrait{justify-content:center;max-width:none}
.portrait{flex:0 0 280px}
.page-body .prose{flex:1 1 360px;max-width:760px}
.page-body .prose>*{margin-bottom:24px}
.page-body .prose>:last-child{margin-bottom:0}
.page-body .prose>:is(h2,h3){margin-top:0}
.page-body .prose>h2{line-height:1.55}
/* The privacy policy: each heading close to its own text, more space between the parts. */
.is-policy .page-body .prose>*{margin-bottom:10px}
.is-policy .page-body .prose>:is(h2,.policy-updated){margin-top:32px}
.is-policy .prose>:is(.cookie-change,.policy-updated){font-family:var(--iki-ui)}
.is-policy .prose>.policy-updated{line-height:1.55}
.is-policy .prose>.cookie-change{--cookie-change-gap:0px}
.width-wide .page-body .prose{max-width:1040px}
.width-full .page-body,.width-full .page-body .prose{max-width:none}
.project-links{display:flex;flex-wrap:wrap;justify-content:center;gap:10px 28px;color:var(--iki-accent)}
.project-links a{display:inline-flex;align-items:center;min-height:44px;border-bottom:1px solid currentColor}
.entry-foot{margin:0;text-align:center;font-size:13px;color:var(--iki-muted)}

/* Comments, the contact form and the support button, as in IkiContact: Bodoni headings, Lora comment
   text, Jost labels, square warm-grey fields and an ink button in spaced capitals. */
${formsCss}
/* The cookie notice, as in IkiCookies: a square card with an ink border and ink buttons. */
${privacyCss}
.cookie-notice,.cookie-change{
  --cookie-bg:var(--iki-bg);--cookie-text:var(--iki-ink);--cookie-border:var(--iki-ink);--cookie-radius:var(--iki-radius);--cookie-font:var(--iki-ui);
  --cookie-button-bg:var(--iki-ink);--cookie-button-text:var(--iki-bg);--cookie-button-radius:var(--iki-radius);--cookie-button-weight:500;
  --cookie-link:var(--iki-accent);
}
.cookie-actions button{font-size:12px;letter-spacing:0.18em;text-transform:uppercase}
.comments,.comment-form,.contact-form,.support,.newsletter{
  --form-size:calc(15px * var(--iki-scale));
  --form-text:var(--iki-ink);--form-muted:var(--iki-muted);--form-line:var(--iki-line);
  --form-field-bg:#FFFFFF;--form-field-border:#BDB5AB;--form-radius:var(--iki-radius);--form-field-height:48px;
  --form-button-bg:var(--iki-ink);--form-button-text:var(--iki-bg);--form-button-radius:var(--iki-radius);
  --form-badge-bg:var(--iki-accent);--form-badge-text:#FFFFFF;
  --form-title-font:var(--iki-heading);--form-title-weight:400;--form-body-font:var(--iki-body);--form-ui-font:var(--iki-ui);
}
.support{margin-top:32px}
.comments{margin-top:56px}
.comment-badge{border-radius:var(--iki-radius)}
.form-button,.support-link{padding:0 32px;font-size:12px;font-weight:500;letter-spacing:0.18em;text-transform:uppercase}
.contact-form{width:100%;max-width:760px;margin:0 auto;gap:18px}
.contact-form .form-row{gap:18px}
.contact-form .form-field{gap:8px;font-size:.9333em;font-weight:500}
.contact-form .field-label{font-size:1em;font-weight:500}
.contact-form :is(input,textarea){padding:12px 14px}
.contact-form .form-actions{gap:16px}
.contact-form .form-button{min-height:48px}

/* 404 */
.not-found{padding:80px 0;display:flex;flex-direction:column;align-items:center;gap:20px;text-align:center}
.not-found-text{margin:0;max-width:520px;font-family:var(--iki-body);font-size:calc(19px * var(--iki-scale));line-height:1.75}
.not-found-links{display:flex;flex-wrap:wrap;justify-content:center;gap:10px 28px;color:var(--iki-accent)}
.not-found-links a{display:flex;align-items:center;min-height:44px;margin-block:var(--iki-tap)}
.not-found-links a::after{white-space:pre;content:" →";content:" →"/""}

/* Header menu in a side column (left or right) on wider screens */
@media (min-width:721px){
[data-menu=left],[data-menu=right]{--iki-side-menu:240px}
[data-menu=left] .site,[data-menu=right] .site{display:grid;grid-template-columns:240px minmax(0,1fr);grid-template-rows:1fr auto}
[data-menu=right] .site{grid-template-columns:minmax(0,1fr) 240px}
[data-menu=left] .masthead,[data-menu=right] .masthead{grid-row:1;border-bottom:0}
[data-menu=left] .masthead{grid-column:1;border-right:1px solid var(--iki-line)}
[data-menu=right] .masthead{grid-column:2;border-left:1px solid var(--iki-line)}
[data-menu=left] .main{grid-column:2;grid-row:1}
[data-menu=right] .main{grid-column:1;grid-row:1}
[data-menu=left] .site-footer,[data-menu=right] .site-footer{grid-column:1/-1;grid-row:2}
[data-menu=left] .masthead-inner,[data-menu=right] .masthead-inner{position:sticky;top:0;align-items:flex-start;gap:40px;padding:40px 32px}
[data-menu=left] .site-name,[data-menu=right] .site-name{font-size:26px;text-align:left}
[data-menu=left] .menu-wide>ul,[data-menu=right] .menu-wide>ul{flex-direction:column;justify-content:flex-start;gap:14px}
[data-menu=left] .menu-wide li>ul,[data-menu=right] .menu-wide li>ul{display:flex;position:static;min-width:0;margin-top:10px;padding:0 0 0 14px;gap:10px;background:none;border:0}
}

/* Narrower screens: fewer columns */
@media (max-width:960px){
.cards-4{grid-template-columns:repeat(2,minmax(0,1fr))}
.lead{gap:32px}
.home-intro.has-story{grid-template-columns:minmax(0,1fr);gap:28px}
.lead-title{font-size:44px}
.post-title{font-size:52px}
.list-title,.is-stories .list-title,.page-title{font-size:48px}
}

/* Phones */
@media (max-width:720px){
.menu-wide{display:none}
.menu-phone{display:block;grid-column:1;grid-row:1}
.masthead-inner{display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;gap:0;padding:18px 20px}
.site-name{grid-column:2;grid-row:1;justify-self:center;font-size:24px;letter-spacing:0.04em}
.site-name,.block-more{display:flex;align-items:center;min-height:44px;margin-block:var(--iki-tap)}
.main,.is-home .main{padding:28px 20px 64px}
.is-post .main{padding:32px 0 64px}
.footer-links a{display:flex;align-items:center;min-height:44px;margin-block:var(--iki-tap)}
.home-blocks{gap:48px}
.lead{display:flex;flex-direction:column;gap:16px}
.lead-photo{order:-1}
.lead-text{gap:16px}
.lead-title{font-size:36px;line-height:1.1}
.lead-excerpt{font-size:calc(17px * var(--iki-scale));line-height:1.55}
.lead .text-link{display:none}
.home-intro{padding:32px 0}
.home-intro p{font-size:24px}
.block{gap:20px}
.block-head{padding-bottom:10px}
.block-title{font-size:26px}
.cards-4,.cards-3,.listing .cards-3{grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 14px}
.cards-2{grid-template-columns:minmax(0,1fr)}
.cards-2 .card-title{font-size:22px;line-height:1.25}
.listing,.is-stories .listing{gap:40px}
.list-title,.is-stories .list-title,.page-title{font-size:40px}
.rows{gap:48px}
.row-link,.row.photo-right .row-link{grid-template-columns:minmax(0,1fr);gap:16px}
.row.photo-right .row-photo{order:0}
.row-title{font-size:26px}
.post-article{gap:22px}
.post-head{padding:0 20px;align-items:flex-start;gap:22px;text-align:left}
.post-title{font-size:38px}
.byline{font-size:13px;font-weight:400;letter-spacing:0;text-transform:none}
.cover-full{padding:0 20px}
.cover-full .photo{aspect-ratio:4/3;border-radius:var(--iki-radius)}
.prose-column{padding:0 20px}
.more-stories{margin-top:16px;padding:32px 20px 0;gap:20px}
.prose{font-size:calc(18px * var(--iki-scale))}
.prose>*{margin-bottom:22px}
.prose blockquote{margin:26px 0;padding-left:16px;border-left:3px solid var(--iki-accent);font-family:var(--iki-ui);font-size:22px;line-height:1.4}
.prose blockquote::before{content:none}
.post-article .prose>.beside{grid-template-columns:minmax(0,1fr);gap:26px;width:auto;margin:4px 0 26px}
.page-article{gap:32px}
.portrait{flex-basis:100%}
.not-found{padding:40px 0}
}

@media (prefers-reduced-motion:reduce){
*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}
}
`;
