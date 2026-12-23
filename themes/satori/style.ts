// Satori's stylesheet. Dark only, so it ignores data-mode. Labels and headings are set in lowercase
// here (textCase "lower"); stored text is never changed. The trailing underscores, the "#" before a
// tag and the brackets around a status are drawn here too, with empty alternative text so screen
// readers skip them. Font sizes are in rem so the text size setting scales them from the root.

import { formsCss } from "../shared/forms-style";
import { privacyCss } from "../shared/privacy";

export const css = String.raw`
@font-face{font-family:"Courier Prime";font-style:normal;font-weight:400;font-display:swap;src:asset(courier-prime-400) format("woff2")}
@font-face{font-family:"Courier Prime";font-style:italic;font-weight:400;font-display:swap;src:asset(courier-prime-400-italic) format("woff2")}

:root{
  --bg:#07060A;--text:#EEE4CF;--muted:#A69C88;--line:rgba(238,228,207,.18);--slot:#15131A;
  --accent-color:var(--accent,#E2B43F);
  --title:var(--font-heading,Georgia),Georgia,"Times New Roman",serif;
  --mono:var(--font-body,"Courier Prime"),"Courier New",monospace;
  --photo-radius:0px;
  --glow:radial-gradient(circle at 19% 28%,rgba(238,228,207,.055),transparent 28%),radial-gradient(circle at 75% 30%,rgba(226,180,63,.035),transparent 28%);
  color-scheme:dark;
}
html{font-size:100%;background:var(--bg)}
html[data-text-size="small"]{font-size:93.75%}
html[data-text-size="large"]{font-size:112.5%}
html[data-rounded]{--photo-radius:6px}
body{margin:0;min-height:100vh;background:var(--glow),var(--bg);color:var(--text);font-family:var(--mono);font-size:1rem;line-height:1.62;letter-spacing:-.02em}
a{color:inherit;text-decoration:none}
a:focus-visible,summary:focus-visible{outline:2px solid var(--accent-color);outline-offset:3px}
ul,ol{list-style:none;margin:0;padding:0}
img{display:block;max-width:100%;height:auto}
a:hover .t{text-decoration:underline;text-underline-offset:5px}
.visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.skip-link{position:absolute;left:16px;top:-100px;z-index:100;padding:10px 16px;background:var(--text);color:var(--bg)}
.skip-link:focus{top:16px}

/* Lowercase labels and headings */
.site-header,.site-footer,.phone-panel,h1,h2,h3,h4,h5,h6,.list-lead,.post-nav,.number,.row-title,.row-label,.pagination,.column,.hero-tagline,.hero-intro,.hero-byline,.hero-quote,.explore,.back-link,.post-meta-line,.post-details dd,.project-row,.status,.tag-links,.updated,.not-found,.empty,.comment-meta,.comment-reply,.comment-cancel-reply,.comment-deleted-note,.comments-closed,.field-label,.form-button,.form-note,.contact-email,.support-link,.comment-pill,.prose ul,.prose blockquote,.prose figcaption,.prose .standalone-link,.cookie-change,.policy-updated{text-transform:lowercase}

/* Frame */
.site{min-height:100vh;display:flex;flex-direction:column}
.site-header{border-bottom:1px solid var(--line)}
.header-bar{max-width:1280px;margin:0 auto;padding:0 48px;min-height:88px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 24px}
.brand{display:inline-flex;align-items:center;gap:10px;font-size:1.1875rem}
.brand-mark{width:16px;height:16px;flex:none;border:1.5px solid var(--text);border-radius:50%}
.main-nav>ul{display:flex;flex-wrap:wrap;gap:8px 32px}
.main-nav a{padding:10px 0}
.main-nav .has-children>ul a{display:inline-block}
.main-nav a:hover{color:var(--accent-color)}
.main-nav a[aria-current]{color:var(--accent-color);box-shadow:inset 0 -2px 0 var(--accent-color)}
.main-nav .has-children{position:relative}
.main-nav .has-children>a::after{content:" +" / "";color:var(--muted)}
.main-nav .has-children>ul{display:none;position:absolute;z-index:20;top:100%;left:-16px;min-width:200px;padding:8px 16px;flex-direction:column;background:var(--bg);border:1px solid var(--line)}
.main-nav .has-children:hover>ul,.main-nav .has-children:focus-within>ul{display:flex}
.phone-menu{display:none}
.phone-menu>summary{list-style:none;min-height:44px;display:inline-flex;align-items:center;gap:8px;font-size:.9375rem;cursor:pointer}
.phone-menu>summary::-webkit-details-marker{display:none}
.phone-menu .label-open::after{content:"_" / ""}
.phone-menu .icon-close,.phone-menu .label-close,.phone-menu[open] .label-open{display:none}
.phone-menu[open] .icon-close,.phone-menu[open] .label-close{display:inline}
.phone-menu[open]>summary{font-size:1rem;position:fixed;z-index:51;top:18px;right:20px}
.phone-panel{position:fixed;inset:0;z-index:50;overflow-y:auto;box-sizing:border-box;padding:18px 20px 40px;background:var(--glow),var(--bg);display:flex;flex-direction:column}
.phone-panel-label{min-height:44px;display:flex;align-items:center;font-size:.875rem;color:var(--muted)}
.phone-nav{padding-top:42px}
.phone-nav>ul:first-child{border-top:1px solid var(--line)}
.phone-nav>ul:first-child>li{position:relative}
.phone-nav>ul:first-child>li::after{content:"→" / "";position:absolute;top:0;right:0;height:64px;display:flex;align-items:center;color:var(--accent-color);pointer-events:none}
.phone-nav>ul:first-child a{display:flex;align-items:center;box-sizing:border-box;min-height:65px;padding-right:32px;border-bottom:1px solid var(--line);font-size:1.625rem}
.phone-nav>ul:first-child>li>a::after{content:"_" / ""}
.phone-nav>ul:first-child ul a{min-height:52px;padding-left:20px;font-size:1.25rem}
.phone-nav a[aria-current]{color:var(--accent-color)}
.phone-extra{display:flex;flex-wrap:wrap;gap:0 20px;margin-top:calc(32px - (44px - 1.62em) / 2);font-size:.875rem;color:var(--muted)}
.phone-extra a{min-height:44px;display:inline-flex;align-items:center}
.site-footer{border-top:1px solid var(--line)}
.footer-bar{max-width:1280px;margin:0 auto;padding:28px 48px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:.875rem;color:var(--muted)}
.footer-links{display:flex;flex-wrap:wrap;gap:6px 22px}
.footer-links ul{display:flex;flex-wrap:wrap;gap:6px 22px}
.footer-links a:hover{color:var(--text)}

/* Main areas */
.main{flex:1;width:100%;max-width:1280px;box-sizing:border-box;margin:0 auto;padding:64px 48px 96px;display:flex;flex-direction:column;gap:40px}
.main-home{padding:72px 48px 96px;gap:80px}
.main-post{padding:48px 48px 96px}
.main-full{max-width:none}

/* Shared pieces */
.number{font-size:1rem}
.list-intro{display:flex;flex-direction:column;gap:12px}
.list-title{margin:0;font-family:var(--title);font-size:4.5rem;font-weight:400;line-height:1;letter-spacing:-.02rem}
.list-title::after{content:"_" / ""}
.tag-title::before{content:"#" / ""}
.list-lead{margin:0;color:var(--muted)}
.list-lead::before{content:"/ " / ""}
.arrow{color:var(--accent-color)}
.status{font-size:.875rem;color:var(--muted)}
.status::before{content:"[" / ""}
.status::after{content:"]" / ""}
.empty{margin:0;color:var(--muted)}
.updated{margin:0;font-size:.875rem;color:var(--muted)}
.post-nav{max-width:760px;display:flex;justify-content:space-between;gap:24px;padding-top:24px;border-top:1px solid var(--line)}
.post-nav a{display:flex;flex-direction:column;min-height:44px}
.post-nav a:hover{color:var(--accent-color)}
.post-nav-label{color:var(--muted)}
.post-nav-newer{margin-left:auto;text-align:right}
.pagination{display:flex;justify-content:space-between;align-items:center;gap:16px;font-size:.875rem}
.pagination-count-first{font-size:.9375rem}
.pagination-links{display:flex;gap:24px}
.pagination a{color:var(--accent-color)}
.pagination a[rel="prev"],.pagination-count{color:var(--muted)}

/* Home */
.hero-row:has(>.hero-quote){display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:72px;align-items:center}
.hero{display:flex;flex-direction:column;gap:22px;max-width:720px}
.hero-quote{margin:0;justify-self:center;display:flex;flex-direction:column;gap:18px}
.hero-quote blockquote{margin:0;font-size:1.75rem;line-height:1.3}
.hero-quote figcaption{font-size:1.1875rem;color:var(--muted)}
.hero-title{margin:0;font-family:var(--title);font-size:6.5rem;font-weight:400;line-height:.9;letter-spacing:.015em;overflow-wrap:anywhere}
.hero-title::after{content:"_" / ""}
.hero-tagline{margin:0;font-size:1.4375rem}
.hero-tagline::before{content:"/ " / ""}
.hero-rule{font-size:1.375rem}
.hero-intro,.hero-byline{margin:0;font-size:1.125rem;line-height:1.7}
.hero-byline{margin-top:-22px}
.marked{border-bottom:1px solid var(--accent-color);padding-bottom:2px}
.explore{align-self:flex-start;margin-top:10px;font-size:1.1875rem;color:var(--accent-color)}
.columns{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.columns-1{grid-template-columns:minmax(0,1fr)}
.columns-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.columns-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.column{border-right:1px solid var(--line);padding:36px 32px 34px;display:flex;flex-direction:column;gap:16px;background:linear-gradient(180deg,rgba(255,255,255,.018),transparent)}
.column:nth-child(4n),.column:last-child{border-right:0}
.column-heading{margin:0;font-size:1.75rem;font-weight:400}
.column-heading a::after{content:"_" / ""}
.column-heading a:hover{color:var(--accent-color)}
.column-items a{display:flex;justify-content:space-between;gap:12px;padding:6px 0}
.column-text{margin:0;color:var(--muted)}
.column-more{margin-top:auto;padding-top:24px;color:var(--accent-color)}

/* Rows */
.row-list{border-bottom:1px solid var(--line)}
.entry-row{display:grid;grid-template-columns:140px minmax(0,1fr) 120px 24px;grid-template-areas:"date title label arrow" ". excerpt excerpt .";column-gap:24px;align-items:baseline;padding:18px 0;border-top:1px solid var(--line)}
.entry-row.no-date{grid-template-columns:minmax(0,1fr) 120px 24px;grid-template-areas:"title label arrow" "excerpt excerpt ."}
.plain-row{display:grid;grid-template-columns:160px minmax(0,1fr) 24px;grid-template-areas:"date title arrow" ". excerpt .";column-gap:24px;align-items:baseline;padding:16px 0;border-top:1px solid var(--line)}
.plain-row.no-date{grid-template-columns:minmax(0,1fr) 24px;grid-template-areas:"title arrow" "excerpt ."}
.row-date{grid-area:date;color:var(--muted)}
.row-title{grid-area:title}
.entry-row .row-title{font-size:1.1875rem}
.row-label{grid-area:label;font-size:.875rem;color:var(--muted)}
.entry-row .arrow,.plain-row .arrow{grid-area:arrow}
.row-excerpt{grid-area:excerpt;margin-top:4px;color:var(--muted);font-size:.9375rem}

/* Projects */
.project-list{border-bottom:1px solid var(--line)}
.project-row{padding:28px 0;border-top:1px solid var(--line);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 24px}
.project-title{display:flex;align-items:center;gap:14px}
.project-icon img{width:48px;height:48px;object-fit:cover;border:1px solid var(--line);border-radius:var(--photo-radius)}
.list-intro .project-icon img{width:64px;height:64px}
.project-name{font-size:1.375rem}
.project-name::after{content:"_" / ""}
a.project-name:hover{color:var(--accent-color)}
.one-line{grid-column:1 / -1;color:var(--muted)}
.project-links{grid-column:1 / -1;display:flex;flex-wrap:wrap;gap:20px;color:var(--accent-color)}
.list-intro .status{align-self:flex-start}

/* Pages */
.page-layout{display:flex;flex-wrap:wrap;gap:56px;align-items:flex-start;max-width:1120px}
.page-portrait{flex:0 0 280px}
.page-portrait img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:var(--photo-radius)}
.page-body{flex:1 1 360px;max-width:760px;display:flex;flex-direction:column;gap:24px}
.width-wide .page-body{max-width:1120px}
.width-wide .prose>*{max-width:none}
.width-full{max-width:none}
.width-full .page-body,.width-full .prose>*{max-width:none}

/* Posts */
.post{display:flex;flex-direction:column;gap:40px}
.back-link{align-self:flex-start;color:var(--muted)}
.back-link:hover{color:var(--text)}
.post-grid{display:grid;grid-template-columns:200px minmax(0,1fr);gap:88px;align-items:start}
.post-details dl{margin:0;display:grid;gap:16px;font-size:.9375rem}
.post-details div::after{content:"_" / "";display:block;margin-top:16px}
.post-details div:last-child::after{content:none}
.post-details dt{margin-bottom:6px;font-size:.8125rem;text-transform:uppercase;color:var(--muted)}
.post-details dd{margin:0}
.post-body{display:flex;flex-direction:column;gap:26px;min-width:0}
.post-title{margin:0;font-family:var(--title);font-size:3.75rem;font-weight:400;line-height:1.08;letter-spacing:-.02rem}
.post-subtitle{margin:0;max-width:640px;font-size:1.1875rem;color:var(--muted)}
.post-meta-line{display:none;margin:0;font-size:.8125rem;color:var(--muted)}
.title-rule{font-size:1.375rem}
.post-cover{margin:10px 0;max-width:760px}
.post-cover img{width:100%;border:1px solid var(--line);border-radius:var(--photo-radius)}
.standfirst{margin:0;max-width:640px;font-size:1.1875rem;line-height:1.6}
.tag-links{display:flex;flex-wrap:wrap;gap:8px 20px;max-width:760px;padding-top:24px;border-top:1px solid var(--line)}
.tag-links a{color:var(--accent-color)}
.tag-links a::before{content:"#" / ""}

/* Body text from Markdown */
.prose{display:flex;flex-direction:column;gap:26px;min-width:0}
.prose>*{margin:0;max-width:640px}
.page-body .prose{gap:24px}
.prose p,.prose ul,.prose ol{font-size:1.0625rem;line-height:1.68}
.prose ul{padding-left:22px}
.prose ol{list-style:decimal;padding-left:22px}
.prose li+li{margin-top:6px}
.prose h2{margin-top:8px;font-size:1.5rem;font-weight:400}
.page-body .prose h2{margin-top:0}
/* The policy keeps each heading close to its text. */
.page-body .prose-policy{gap:10px}
.page-body .prose-policy>:is(h2,.policy-updated){margin-top:22px}
.prose>.policy-updated{line-height:1.62}
.prose-policy ul{text-transform:none}
.prose h2::after{content:"_" / ""}
.prose h3{font-size:1.25rem;font-weight:400}
.prose h4{font-size:1.0625rem;font-weight:400}
.prose a{color:var(--accent-color);text-decoration:underline;text-underline-offset:4px}
.prose .standalone-link{align-self:flex-start;font-size:1rem;line-height:1.62}
.prose .standalone-link a{display:inline-block;padding-bottom:2px;border-bottom:1px solid currentColor;text-decoration:none}
.prose strong{font-weight:700}
.prose blockquote{margin:8px 0;padding-left:20px;border-left:1px solid var(--accent-color);font-size:1.1875rem;font-style:italic;line-height:1.6}
.prose blockquote p{margin:0;font:inherit}
.prose img{width:100%;border:1px solid var(--line);border-radius:var(--photo-radius)}
.prose figure,.prose .photo-block{margin:10px 0;max-width:760px}
.prose figcaption{margin-top:10px;font-size:.875rem;color:var(--muted);text-align:center}
.prose iframe{display:block;width:100%;aspect-ratio:16/9;border:1px solid var(--line)}
.prose pre{overflow-x:auto;max-width:760px;padding:16px;border:1px solid var(--line);background:var(--slot);font-size:.875rem;line-height:1.6}
.prose code{font-family:var(--mono)}
.prose hr{width:100%;border:0;border-top:1px solid var(--line)}
.prose table{border-collapse:collapse;font-size:.9375rem}
.prose th,.prose td{padding:8px 12px;border-bottom:1px solid var(--line);text-align:left}

/* 404 */
.not-found{padding:80px 0;display:flex;flex-direction:column;gap:20px}
.not-found-text{margin:0;max-width:520px;font-size:1.0625rem;line-height:1.68}
.not-found-links{display:flex;flex-wrap:wrap;gap:10px 28px;color:var(--accent-color)}

/* Comments, the contact form and the support button, as in SatoriContact: Courier labels in
   lowercase, square outlined fields on the page's own background, and a bracketed accent button.
   Names and comment text keep their case. */
${formsCss}
/* The cookie notice, as in SatoriCookies: lowercase on a near-black card with outlined buttons. */
${privacyCss}
.cookie-notice,.cookie-change{
  --cookie-bg:#100E15;--cookie-text:var(--text);--cookie-border:rgba(238,228,207,.4);--cookie-font:var(--mono);
  --cookie-button-bg:transparent;--cookie-button-text:var(--text);--cookie-button-border:1px solid var(--text);
  --cookie-link:var(--accent-color);--cookie-change-gap:0px;
}
.cookie-notice,.cookie-actions button{text-transform:lowercase}
.comments,.comment-form,.contact-form,.support,.newsletter{
  --form-text:var(--text);--form-muted:var(--muted);--form-line:var(--line);
  --form-field-bg:transparent;--form-field-border:rgba(238,228,207,.35);--form-radius:0;--form-field-height:46px;
  --form-button-bg:transparent;--form-button-text:var(--accent-color);--form-button-border:1px solid var(--accent-color);--form-button-radius:0;
  --form-badge-bg:var(--accent-color);--form-badge-text:var(--bg);
  --form-title-font:var(--title);--form-title-weight:400;--form-body-font:var(--mono);--form-ui-font:var(--mono);
  --form-success:#7FB8A4;--form-error:#D98C6C;
}
.comments,.contact-form{max-width:760px}
.comments{margin-top:16px}
.comment-name{text-transform:none}
.comment-badge{border-radius:0}
.form-button,.support-link{font-weight:400}
.form-button::before,.support-link::before{content:"[ " / ""}
.form-button::after,.support-link::after{content:" ]" / ""}
.contact-form{--form-size:1rem;--form-gap:18px;--form-button-height:46px}
.contact-form .form-field{gap:8px;font-size:.875em}
.contact-form .field-label{font-size:1em;font-weight:500}
.contact-form .form-field input,.contact-form .form-field textarea{padding-inline:14px}
.contact-form .form-actions{gap:16px}
.contact-form .form-note{font-size:.8125em}

/* Side menus: the header becomes a column beside the page on wide screens. */
@media (min-width:960px){
  [data-menu="left"] .site,[data-menu="right"] .site{display:grid;grid-template-columns:240px minmax(0,1fr);grid-template-rows:1fr auto}
  [data-menu="right"] .site{grid-template-columns:minmax(0,1fr) 240px}
  [data-menu="left"] .site-header,[data-menu="right"] .site-header{grid-row:1 / span 2;border-bottom:0}
  [data-menu="left"] .site-header{grid-column:1;border-right:1px solid var(--line)}
  [data-menu="right"] .site-header{grid-column:2;border-left:1px solid var(--line)}
  [data-menu="left"] .main,[data-menu="left"] .site-footer{grid-column:2}
  [data-menu="right"] .main,[data-menu="right"] .site-footer{grid-column:1}
  [data-menu="left"] .main,[data-menu="right"] .main{grid-row:1}
  [data-menu="left"] .site-footer,[data-menu="right"] .site-footer{grid-row:2}
  [data-menu="left"] .header-bar,[data-menu="right"] .header-bar{position:sticky;top:0;max-width:none;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:32px;padding:32px 28px}
  [data-menu="left"] .main-nav>ul,[data-menu="right"] .main-nav>ul{flex-direction:column;gap:0}
  [data-menu="left"] .main-nav a,[data-menu="right"] .main-nav a{padding:6px 0}
  [data-menu="left"] .main-nav a[aria-current],[data-menu="right"] .main-nav a[aria-current]{box-shadow:none}
  [data-menu="left"] .main-nav a[aria-current]::before,[data-menu="right"] .main-nav a[aria-current]::before{content:"> " / ""}
  [data-menu="left"] .main-nav .has-children>ul,[data-menu="right"] .main-nav .has-children>ul{display:flex;position:static;min-width:0;padding:0 0 0 16px;background:none;border:0}
  [data-menu="left"] .main-nav .has-children>a::after,[data-menu="right"] .main-nav .has-children>a::after{content:none}
}

@media (max-width:1023px){
  .columns,.columns-3{grid-template-columns:repeat(2,minmax(0,1fr))}
  .column:nth-child(2n){border-right:0}
  .column:nth-child(n+3){border-top:1px solid var(--line)}
  .post-grid{grid-template-columns:160px minmax(0,1fr);gap:48px}
}

/* Phones */
@media (max-width:759px){
  .header-bar{flex-wrap:nowrap;min-height:0;padding:18px 20px}
  .main-nav{display:none}
  .phone-menu{display:block}
  .main{padding:32px 20px 64px;gap:32px}
  .main-post{padding:32px 20px 64px;gap:22px}
  .main-home{padding:48px 20px 64px;gap:48px}
  /* Small links keep their place in the text; the area around each grows to 44px. */
  .brand,.footer-links a,.pagination a,.back-link,.explore,.not-found-links a,.tag-links a,.project-links a,.standalone-link a{position:relative}
  .brand::after,.footer-links a::after,.pagination a::after,.back-link::after,.explore::after,.not-found-links a::after,.tag-links a::after,.project-links a::after,.standalone-link a::after{content:"";position:absolute;left:-4px;right:-4px;top:50%;height:44px;transform:translateY(-50%)}
  .list-title{font-size:2.75rem}
  .hero{gap:16px}
  .hero-title{font-size:3.5rem;line-height:.95;letter-spacing:-.02rem}
  .hero-tagline{font-size:1.125rem}
  .hero-row:has(>.hero-quote){display:block}
  .hero-rule,.hero-byline,.hero-quote{display:none}
  .hero-intro{font-size:1rem;line-height:1.62}
  .explore{margin-top:0;font-size:1rem}
  .marked{padding-bottom:0}
  .columns,.columns-1,.columns-2,.columns-3{grid-template-columns:minmax(0,1fr);border-bottom:0}
  .column{position:relative;flex-direction:row;align-items:center;gap:8px;padding:0;border-right:0;border-top:0;border-bottom:1px solid var(--line);background:none}
  .column:nth-child(n+3){border-top:0}
  .column::after{content:"→" / "";position:absolute;right:0;top:50%;transform:translateY(-50%);color:var(--accent-color);pointer-events:none}
  .column .number{color:var(--muted)}
  .column-heading{flex:1;font-size:1rem}
  .column-heading a{display:flex;align-items:center;min-height:72px;padding-right:32px}
  .column-rule,.column-items,.column-text,.column-more{display:none}
  .entry-row{grid-template-columns:minmax(0,1fr) 24px;grid-template-areas:"date arrow" "title arrow" "excerpt excerpt";row-gap:2px;padding:14px 0}
  .entry-row.no-date{grid-template-columns:minmax(0,1fr) 24px;grid-template-areas:"title arrow" "excerpt excerpt"}
  .plain-row{grid-template-columns:minmax(0,1fr) 24px;grid-template-areas:"date arrow" "title arrow" "excerpt excerpt";row-gap:2px;padding:14px 0}
  .row-label{display:none}
  .row-date{font-size:.875rem}
  .page-portrait{flex-basis:100%}
  .post{gap:22px}
  .post-grid{display:block}
  .post-details{display:none}
  .post-body{gap:22px}
  .post-title{font-size:2.5rem;line-height:1}
  .post-meta-line{display:block}
  .title-rule{display:none}
  .post-cover{margin:0}
  .post-cover img{aspect-ratio:4/3;object-fit:cover;border:0}
  .prose img{box-sizing:border-box}
  .main-post .prose{gap:22px}
  .main-post .prose,.main-post .standfirst{text-transform:lowercase}
  .prose blockquote{margin:4px 0;padding-left:16px;border-left-width:3px;font-size:1.375rem;line-height:1.4}
}
`;
