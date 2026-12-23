// Ma's one stylesheet, built from docs/design/themes/Ma*.dc.html. Light only, so data-mode is ignored.
// Everything is set in Jost as in the mocks; headings follow --font-heading and reading text
// --font-body. Phones start at 720px and below. Photos fade in with a CSS scroll timeline only when
// the visitor allows motion and the browser supports it; there is no script.

import type { ThemeAsset } from "../../src/render/types";
import { formsCss } from "../shared/forms-style";
import { privacyCss } from "../shared/privacy";

const font = (file: string): ThemeAsset => ({ source: `/_kaku/fonts/${file}.woff2`, contentType: "font/woff2" });

export const assets: Record<string, ThemeAsset> = {
  "jost-300": font("jost-latin-300-normal"),
  "jost-400": font("jost-latin-400-normal"),
  "jost-400-italic": font("jost-latin-400-italic"),
  "jost-500": font("jost-latin-500-normal"),
};

export const css = String.raw`
@font-face{font-family:"Jost";font-style:normal;font-weight:300;font-display:swap;src:asset(jost-300) format("woff2")}
@font-face{font-family:"Jost";font-style:normal;font-weight:400;font-display:swap;src:asset(jost-400) format("woff2")}
@font-face{font-family:"Jost";font-style:italic;font-weight:400;font-display:swap;src:asset(jost-400-italic) format("woff2")}
@font-face{font-family:"Jost";font-style:normal;font-weight:500;font-display:swap;src:asset(jost-500) format("woff2")}

:root{
--ma-bg:#FFFFFF;--ma-ink:#111111;--ma-muted:#6B6B6B;--ma-line:#E6E6E6;--ma-slot:#EEF1F2;
--ma-accent:var(--accent,#111111);
--ma-heading:var(--font-heading,"Jost"),"Jost",system-ui,sans-serif;
--ma-body:var(--font-body,"Jost"),"Jost",system-ui,sans-serif;
--ma-scale:1;--ma-radius:0px;
/* Pulls a 44px link back to the height of its line of text, so it keeps the size a finger needs and
   the mock's spacing. The em is that of the element that uses it. */
--ma-tap:calc((1.6em - 44px) / 2);
color-scheme:light;
}
[data-text-size=small]{--ma-scale:0.9}
[data-text-size=large]{--ma-scale:1.12}
[data-rounded]{--ma-radius:6px}

*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--ma-bg);color:var(--ma-ink);font-family:var(--ma-body);font-size:calc(15px * var(--ma-scale));font-weight:400;line-height:1.6}
a{color:inherit;text-decoration:none}
ul,ol{list-style:none;margin:0;padding:0}
img{max-width:100%;height:auto}
a:hover .t,a.t:hover{text-decoration:underline;text-underline-offset:6px;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--ma-ink);outline-offset:3px}
.visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip-link{position:absolute;left:16px;top:-120px;z-index:40;padding:12px 18px;background:var(--ma-ink);color:var(--ma-bg)}
.skip-link:focus{top:16px}
.skip-link:focus-visible{outline-color:var(--ma-accent)}

/* Frame: header menu at the top, or off. Side placements follow below. */
.site{min-height:100vh;display:flex;flex-direction:column}
.site-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:24px 48px;padding:40px 64px}
.site-name{font-family:var(--ma-heading);font-size:14px;font-weight:500;letter-spacing:0.22em;text-transform:uppercase}
.menu-wide>ul{display:flex;flex-wrap:wrap;gap:10px 32px;font-size:12px;letter-spacing:0.22em;text-transform:uppercase;color:var(--ma-muted)}
.menu-wide a{display:inline-block;padding:4px 0}
.menu-wide a:hover{color:var(--ma-ink)}
.menu-wide a[aria-current]{color:var(--ma-ink);border-bottom:1px solid var(--ma-accent)}
.menu-wide li{position:relative}
.menu-wide li>ul{display:none;position:absolute;top:100%;left:-18px;z-index:10;min-width:200px;padding:12px 18px;flex-direction:column;gap:10px;background:var(--ma-bg);border:1px solid var(--ma-line)}
.menu-wide li:hover>ul,.menu-wide li:focus-within>ul{display:flex}
.main{flex:1;min-width:0;padding:96px 64px 120px}
.is-home .main{padding-top:48px}
.site-footer{display:flex;flex-wrap:wrap;align-items:center;gap:8px 24px;padding:32px 64px 40px;border-top:1px solid var(--ma-line);font-size:12px;color:var(--ma-muted)}
.site-footer ul{display:flex;flex-wrap:wrap;gap:8px 24px}
.site-footer a:hover{color:var(--ma-ink)}
.footer-note{margin:0}

/* Header menu in a side column on wider screens: left is Ma's own placement */
@media (min-width:721px){
[data-menu=left] .site,[data-menu=right] .site{display:grid;grid-template-columns:200px minmax(0,1fr);grid-template-rows:auto 1fr}
[data-menu=right] .site{grid-template-columns:minmax(0,1fr) 200px}
[data-menu=left] .site-header,[data-menu=right] .site-header{grid-row:1;flex-direction:column;flex-wrap:nowrap;align-items:flex-start;justify-content:flex-start;gap:72px}
[data-menu=left] .site-header{grid-column:1;padding:48px 0 0 48px}
[data-menu=right] .site-header{grid-column:2;padding:48px 48px 0 0}
[data-menu=left] .menu-wide>ul,[data-menu=right] .menu-wide>ul{flex-direction:column;flex-wrap:nowrap;gap:14px}
[data-menu=left] .menu-wide a,[data-menu=right] .menu-wide a{display:inline;padding:0}
[data-menu=left] .menu-wide a[aria-current],[data-menu=right] .menu-wide a[aria-current]{border-bottom:0;border-left:1px solid var(--ma-accent);padding-left:10px}
[data-menu=left] .menu-wide li>ul,[data-menu=right] .menu-wide li>ul{display:flex;position:static;min-width:0;margin-top:10px;padding:0 0 0 14px;gap:10px;background:none;border:0}
[data-menu=left] .main{grid-column:2;grid-row:1/span 2;padding:168px 64px 120px 24px}
[data-menu=right] .main{grid-column:1;grid-row:1/span 2;padding:168px 24px 120px 64px}
[data-menu=left] .is-home .main,[data-menu=right] .is-home .main{padding-top:48px}
[data-menu=left] .site-footer,[data-menu=right] .site-footer{grid-row:2;align-self:end;flex-direction:column;flex-wrap:nowrap;align-items:flex-start;gap:8px;padding-top:72px;padding-bottom:48px;border-top:0}
[data-menu=left] .site-footer{grid-column:1;padding-left:48px;padding-right:0}
[data-menu=right] .site-footer{grid-column:2;padding-left:0;padding-right:48px}
[data-menu=left] .site-footer ul,[data-menu=right] .site-footer ul{flex-direction:column;gap:8px}
[data-menu=left] .footer-owner,[data-menu=right] .footer-owner{display:none}
}

/* Phone menu: a <details> button that opens a full-screen panel */
.menu-phone{display:none}
.menu-phone>summary{list-style:none;cursor:pointer;min-height:44px;display:flex;align-items:center;font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.menu-phone>summary::-webkit-details-marker{display:none}
.menu-close{display:none;align-items:center;gap:8px;font-size:15px;letter-spacing:0;text-transform:none}
.menu-phone[open]>summary{position:fixed;top:18px;right:20px;z-index:31}
.menu-phone[open] .menu-open{display:none}
.menu-phone[open] .menu-close{display:inline-flex}
.menu-panel{position:fixed;inset:0;z-index:30;overflow-y:auto;padding:18px 20px 40px;background:var(--ma-bg);color:var(--ma-ink)}
.menu-panel-label{margin:0;min-height:44px;display:flex;align-items:center;font-size:14px;color:var(--ma-muted)}
.menu-panel nav{padding-top:42px}
.menu-panel-list{border-top:1px solid var(--ma-line)}
.menu-panel-list>li>a{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:65px;border-bottom:1px solid var(--ma-line);font-family:var(--ma-heading);font-size:28px;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.menu-panel-list>li>a::after{content:"→";content:"→"/"";font-size:16px;color:var(--ma-accent)}
.menu-panel-list li>ul a{display:flex;align-items:center;min-height:48px;padding-left:20px;border-bottom:1px solid var(--ma-line);font-size:18px;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.menu-panel-list a[aria-current]{color:var(--ma-accent)}
.menu-panel-extra{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:32px;font-size:14px;color:var(--ma-muted)}
.menu-panel-extra a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}

/* Shared pieces */
.label{font-size:12px;letter-spacing:0.22em;text-transform:uppercase;color:var(--ma-muted)}
p.label{margin:0}
.text-link{align-self:flex-start;font-size:12px;letter-spacing:0.22em;text-transform:uppercase;color:var(--ma-accent);border-bottom:1px solid currentColor;padding-bottom:3px}
.photo{display:block;width:100%;overflow:hidden;background:var(--ma-slot);border-radius:var(--ma-radius)}
.photo img{display:block;width:100%;height:100%;object-fit:cover}
.shape-4x5{aspect-ratio:4/5}
.shape-4x3{aspect-ratio:4/3}
.shape-3x2{aspect-ratio:3/2}
.shape-16x9{aspect-ratio:16/9}
.empty{margin:0;color:var(--ma-muted)}
.tags{display:flex;flex-wrap:wrap;gap:8px 24px;font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.tags a{display:inline-flex;align-items:center;min-height:32px;color:var(--ma-accent)}
.tags a:hover{text-decoration:underline;text-underline-offset:4px}

/* Home */
.home-blocks{display:flex;flex-direction:column;gap:120px}
.intro{padding-top:120px;max-width:760px;display:flex;flex-direction:column;gap:24px}
.intro-title{margin:0;font-family:var(--ma-heading);font-size:64px;line-height:1.05;font-weight:300;letter-spacing:0.1em;text-transform:uppercase}
.intro-text{margin:0;max-width:460px;color:var(--ma-muted)}
.block{display:flex;flex-direction:column;gap:40px}
.block-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px}
.block-head.is-quiet{display:contents}
.block-title{margin:0;font-family:var(--ma-heading);font-size:14px;font-weight:500;letter-spacing:0.22em;text-transform:uppercase}
.block .prose{max-width:640px}

/* Feature rows: photo and text swap sides */
.features{display:flex;flex-direction:column;gap:140px}
.feature{display:flex;flex-wrap:wrap;align-items:center;gap:64px}
.feature.is-reversed{flex-direction:row-reverse}
.feature-photo{flex:1 1 440px}
.feature-text{flex:1 1 280px;max-width:360px;display:flex;flex-direction:column;gap:16px;padding:40px 0}
.feature.no-photo .feature-text{max-width:640px;padding:0}
.feature-title{margin:0;font-family:var(--ma-heading);font-size:40px;line-height:1.1;font-weight:400;letter-spacing:0.12em;text-transform:uppercase}
.feature-summary{margin:0;color:var(--ma-muted)}

/* Section and tag lists */
.listing{display:flex;flex-direction:column;gap:64px}
.layout-offset-grid .listing{gap:72px}
.list-head{display:flex;flex-direction:column;gap:12px}
.list-title{margin:0;font-family:var(--ma-heading);font-size:56px;line-height:1.05;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.list-note{margin:0;color:var(--ma-muted)}
.offset-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:40px 64px}
.offset-grid>li:nth-child(even){margin-top:96px}
.tile{display:flex;flex-direction:column;gap:14px}
.tile-caption{display:flex;justify-content:space-between;gap:12px;font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.tile-meta{color:var(--ma-muted);text-align:right}
.tile-summary{color:var(--ma-muted)}
.journal{border-bottom:1px solid var(--ma-line)}
.journal-row{display:grid;grid-template-columns:160px minmax(0,1fr) 200px;gap:32px;align-items:center;padding:28px 0;border-top:1px solid var(--ma-line)}
.journal-row.no-photo{grid-template-columns:160px minmax(0,1fr)}
.journal-date{white-space:nowrap;font-size:12px;letter-spacing:0.22em;text-transform:uppercase;color:var(--ma-muted)}
.journal-main{display:flex;flex-direction:column;gap:6px}
.journal-title{font-family:var(--ma-heading);font-size:22px;font-weight:300}
.journal-summary{color:var(--ma-muted)}
.plain-rows{display:flex;flex-direction:column;border-bottom:1px solid var(--ma-line)}
.plain-row{display:grid;grid-template-columns:160px minmax(0,1fr);gap:24px;padding:18px 0;border-top:1px solid var(--ma-line)}
.plain-title{font-family:var(--ma-heading);font-size:18px;font-weight:300}
.pagination{display:flex;align-items:center;justify-content:space-between;gap:16px;font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.pagination-count{color:var(--ma-muted)}
.pagination-links{display:flex;flex-wrap:wrap;column-gap:28px}
.pagination a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}
.pagination a[rel=prev]{color:var(--ma-muted)}
.pagination a[rel=next]{color:var(--ma-accent)}
.is-tag .pagination{font-size:14px;letter-spacing:0;text-transform:none}
.is-tag .pagination a[rel=next]{font-weight:500}
.pagination a::before,.pagination a::after{white-space:pre}
.pagination a[rel=prev]::before{content:"← ";content:"← "/""}
.pagination a[rel=next]::after{content:" →";content:" →"/""}

/* Posts and projects */
.post-article,.project-article{display:flex;flex-direction:column;gap:48px}
.project-article{gap:96px}
.post-date-phone{display:none}
.post-head{display:flex;flex-direction:column;gap:18px;max-width:760px}
.post-title{margin:0;font-family:var(--ma-heading);font-size:48px;line-height:1.05;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.standfirst{margin:0;max-width:640px;font-size:calc(18px * var(--ma-scale));line-height:1.7;font-weight:300;color:var(--ma-muted)}
.byline{margin:0;font-size:13px;color:var(--ma-muted)}
.project-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:48px}
.project-heading{display:flex;flex-direction:column;gap:20px}
.project-title{margin:0;font-family:var(--ma-heading);font-size:72px;line-height:1;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.facts{margin:0;display:grid;grid-template-columns:auto auto;gap:6px 24px;font-size:13px}
.facts dt{color:var(--ma-muted)}
.facts dd{margin:0}
.project-links{display:flex;flex-wrap:wrap;gap:16px 32px}
.project-links .text-link{display:inline-flex;align-items:center;min-height:44px;padding-bottom:0}
.entry-nav{display:flex;justify-content:space-between;gap:24px;padding-top:32px;border-top:1px solid var(--ma-line);font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.entry-nav a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}
.entry-nav-all{flex:none;margin-left:auto}
.entry-nav a::before,.entry-nav a::after{white-space:pre}
.entry-nav-earlier::before{content:"← ";content:"← "/""}
.entry-nav-all::after{content:" →";content:" →"/""}
.project-nav{display:flex;justify-content:space-between;gap:24px;padding-top:32px;border-top:1px solid var(--ma-line);font-size:12px;letter-spacing:0.22em;text-transform:uppercase}
.project-nav a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}
.project-nav span{white-space:pre}
.project-nav a:hover{color:var(--ma-accent)}
.project-nav-after{margin-left:auto;text-align:right}

/* Reading text, from the entry's Markdown */
.prose{max-width:640px;font-family:var(--ma-body);font-size:calc(18px * var(--ma-scale));line-height:1.75;font-weight:300;overflow-wrap:break-word}
.prose>*{margin:0 0 26px}
.prose>:last-child{margin-bottom:0}
.prose h2{margin-top:40px;font-family:var(--ma-heading);font-size:14px;line-height:1.5;font-weight:500;letter-spacing:0.22em;text-transform:uppercase}
.prose h3{margin-top:32px;font-family:var(--ma-heading);font-size:20px;line-height:1.3;font-weight:400;letter-spacing:0.08em;text-transform:uppercase}
.prose strong{font-weight:500}
.prose a{color:var(--ma-accent);text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
.prose .standalone-link{font-size:calc(15px * var(--ma-scale));line-height:1.6;font-weight:400}
.prose .standalone-link a{display:inline-block;padding-bottom:2px;border-bottom:1px solid currentColor;text-decoration:none}
.prose ul{list-style:disc;padding-left:22px}
.prose ol{list-style:decimal;padding-left:22px}
.prose li+li{margin-top:6px}
.prose blockquote{margin:42px 0;font-family:var(--ma-heading);font-size:30px;line-height:1.3;font-weight:300;letter-spacing:0.08em;text-transform:uppercase}
.prose blockquote p{margin:0}
.prose blockquote p+p{margin-top:16px}
/* A project's photos use the whole width: a tall one beside the paragraph before it, and two in one
   paragraph as square details, the second set lower. */
.project-article .prose{max-width:none}
.project-article .prose>*{max-width:640px}
.project-article .prose>:is(.beside,p:has(>img+img)){max-width:none;margin-block:96px}
.project-article .prose>:is(.beside,p:has(>img+img)):first-child{margin-top:0}
.project-article .prose>:is(.beside,p:has(>img+img)):last-child{margin-bottom:0}
.prose>.beside{display:flex;flex-wrap:wrap;align-items:center;gap:64px}
.prose>.beside>:first-child{flex:1 1 280px;max-width:420px;margin:0;line-height:1.7}
.prose>.beside>:last-child{flex:1 1 360px;margin:0}
.project-article .prose>p:has(>img+img){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}
.project-article .prose>p>img+img,.project-article .prose>p>img:has(+img){aspect-ratio:1;object-fit:cover}
.project-article .prose>p>img:nth-child(even){margin-top:96px}
.prose img{display:block;width:100%;height:auto;border-radius:var(--ma-radius)}
.prose figure{margin-left:0;margin-right:0}
.prose figcaption{margin-top:10px;font-size:13px;font-weight:400;color:var(--ma-muted)}
.prose .embed iframe{display:block;width:100%;aspect-ratio:16/9;border:0}
.prose pre{padding:16px 18px;overflow-x:auto;background:var(--ma-slot);font-size:15px;line-height:1.6;border-radius:var(--ma-radius)}
.prose code{font-size:0.88em}
.prose hr{border:0;border-top:1px solid var(--ma-line)}
.prose table{width:100%;border-collapse:collapse;font-size:15px}
.prose th,.prose td{padding:8px 10px;border-bottom:1px solid var(--ma-line);text-align:left}

/* Pages */
.page-article{display:flex;flex-direction:column;gap:64px}
.page-head{display:flex;flex-direction:column;gap:12px}
.page-title{margin:0;font-family:var(--ma-heading);font-size:56px;line-height:1.05;font-weight:300;letter-spacing:0.12em;text-transform:uppercase}
.page-lede{margin:0;max-width:640px;color:var(--ma-muted)}
.page-body{display:flex;flex-wrap:wrap;align-items:flex-start;gap:56px;max-width:1040px}
.portrait{flex:0 0 280px}
.page-body .prose{flex:1 1 360px;max-width:680px}
.page-body .prose>*{margin-bottom:24px}
.page-body .prose>:last-child{margin-bottom:0}
.page-body .prose>:is(h2,h3){margin-top:0}
.page-body .prose>h2{line-height:1.6}
/* The privacy policy: each heading close to its own text, more space between the parts. */
.is-policy .page-body .prose>*{margin-bottom:10px}
.is-policy .page-body .prose>:is(h2,.policy-updated){margin-top:32px}
.is-policy .prose>:is(.cookie-change,.policy-updated){font-weight:400}
.is-policy .prose>.policy-updated{line-height:1.6}
.is-policy .prose>.cookie-change{--cookie-change-gap:0px}
.width-wide .page-body,.width-wide .page-body .prose{max-width:1040px}
.width-full .page-body,.width-full .page-body .prose{max-width:none}
.entry-foot{margin:0;font-size:13px;color:var(--ma-muted)}

/* Comments, the contact form and the support button, as in MaContact: Jost throughout, light
   headings in spaced capitals, square grey fields and an ink button. */
${formsCss}
/* The cookie notice, as in MaCookies: a square white card and outlined buttons in spaced capitals. */
${privacyCss}
.cookie-notice,.cookie-change{
  --cookie-bg:var(--ma-bg);--cookie-text:var(--ma-ink);--cookie-border:var(--ma-ink);--cookie-radius:var(--ma-radius);--cookie-font:var(--ma-body);
  --cookie-button-bg:var(--ma-bg);--cookie-button-text:var(--ma-ink);--cookie-button-border:1px solid var(--ma-ink);--cookie-button-radius:var(--ma-radius);
  --cookie-link:var(--ma-accent);
}
.cookie-actions button{font-size:12px;letter-spacing:0.18em;text-transform:uppercase}
.comments,.comment-form,.contact-form,.support,.newsletter{
  --form-size:calc(15px * var(--ma-scale));
  --form-text:var(--ma-ink);--form-muted:var(--ma-muted);--form-line:var(--ma-line);
  --form-field-bg:#FFFFFF;--form-field-border:#BDBDBD;--form-radius:var(--ma-radius);--form-field-height:48px;
  --form-button-bg:var(--ma-ink);--form-button-text:var(--ma-bg);--form-button-radius:var(--ma-radius);
  --form-badge-bg:var(--ma-ink);--form-badge-text:var(--ma-bg);
  --form-title-font:var(--ma-heading);--form-title-weight:300;--form-body-font:var(--ma-body);--form-ui-font:var(--ma-body);
}
.comments{max-width:680px}
.comments-title,.comment-form-title{letter-spacing:0.12em;text-transform:uppercase}
.comment-badge{border-radius:var(--ma-radius)}
.form-button,.support-link{padding:0 32px;font-size:12px;font-weight:400;letter-spacing:0.22em;text-transform:uppercase}
.contact-form{width:100%;max-width:680px;gap:18px}
.contact-form .form-row{gap:18px}
.contact-form .form-field{gap:8px;font-size:.9333em;font-weight:500}
.contact-form .field-label{font-size:1em;font-weight:500}
.contact-form :is(input,textarea){padding:12px 14px}
.contact-form .form-actions{gap:16px}
.contact-form .form-button{min-height:48px}

/* 404 */
.not-found{padding:80px 0;display:flex;flex-direction:column;gap:20px}
.not-found-text{margin:0;max-width:520px;font-size:calc(18px * var(--ma-scale));line-height:1.75;font-weight:300}
.not-found-links{display:flex;flex-wrap:wrap;gap:10px 28px;color:var(--ma-accent)}
.not-found-links a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}
.not-found-links a::after{white-space:pre;content:" →";content:" →"/""}

/* Fade-in: photos rise into place as they scroll into view. Without scroll timelines, or with
   reduced motion on, they simply show. */
@keyframes ma-rise{from{opacity:0;transform:translateY(24px)}}
@media (prefers-reduced-motion:no-preference){
@supports (animation-timeline:view()){
.rise,.prose img{animation:ma-rise linear both;animation-timeline:view();animation-range:entry 0% entry 60%}
}
}

/* The offset grid's title is set wider and with more air than the other lists' */
@media (min-width:721px){
.layout-offset-grid .list-title{line-height:1.6;letter-spacing:0.14em}
}

/* Narrower screens */
@media (max-width:1100px){
.intro-title{font-size:48px}
.project-title{font-size:56px}
.features{gap:96px}
.feature{gap:40px}
.journal-row{grid-template-columns:120px minmax(0,1fr) 140px;gap:24px}
.journal-row.no-photo{grid-template-columns:120px minmax(0,1fr)}
}

/* Phones */
@media (max-width:720px){
.site-header{flex-wrap:nowrap;padding:20px;gap:16px}
.site-name{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap);font-size:13px}
.menu-wide{display:none}
.menu-phone{display:block}
.main,.is-home .main{padding:64px 20px 80px}
.is-post .main,.is-project .main,.is-page .main{padding:32px 20px 64px}
.site-footer{padding:24px 20px 32px}
.site-footer li a{display:flex;align-items:center;min-height:44px;margin-block:var(--ma-tap)}
.home-blocks{gap:72px}
.intro{padding-top:0;gap:18px}
.intro .label{font-size:11px}
.intro-title{font-size:34px;line-height:1.15;letter-spacing:0.08em}
.features{gap:56px}
.feature,.feature.is-reversed{flex-direction:column;align-items:stretch;gap:12px}
.feature-photo{flex:none}
.feature-text{flex:none;max-width:none;padding:0;gap:12px}
.feature .label{font-size:11px}
.feature-title{font-size:24px;line-height:1.6;font-weight:300;letter-spacing:0.1em}
.feature .text-link{display:none}
.listing{gap:40px}
.list-title,.page-title{font-size:34px;letter-spacing:0.1em}
.offset-grid{grid-template-columns:minmax(0,1fr);gap:48px}
.offset-grid>li:nth-child(even){margin-top:0}
.journal-row,.journal-row.no-photo{grid-template-columns:minmax(0,1fr) 96px;gap:8px 16px;padding:20px 0}
.journal-row.no-photo{grid-template-columns:minmax(0,1fr)}
.journal-date{grid-column:1}
.journal-main{grid-column:1}
.journal-row .photo{grid-column:2;grid-row:1/span 2}
.journal-title{font-size:19px}
.plain-row{grid-template-columns:minmax(0,1fr);gap:4px}
.post-article,.project-article{gap:22px}
.post-article>.photo{aspect-ratio:4/3}
.post-date-wide{display:none}
.post-date-phone{display:inline}
.post-head{gap:22px}
.post-title{font-size:30px}
.project-title{font-size:34px;letter-spacing:0.1em}
.project-head{gap:24px}
.project-article .prose>:is(.beside,p:has(>img+img)){margin-block:32px}
.prose>.beside{gap:22px}
.prose>.beside>:first-child{flex-basis:100%;max-width:none}
.project-article .prose>p:has(>img+img){gap:12px}
.project-article .prose>p>img:nth-child(even){margin-top:32px}
.prose blockquote{margin:26px 0;padding-left:16px;border-left:3px solid var(--ma-accent);font-size:22px;line-height:1.4;font-weight:400;font-style:italic;letter-spacing:0;text-transform:none}
.page-article{gap:32px}
.portrait{flex-basis:100%}
.not-found{padding:24px 0}
}
`;
