// The layout every theme shares for comments, the contact form, the newsletter signup and the support
// button, from docs/design/PostComments.dc.html and the themes' contact mocks. Colours, fonts and
// corners come from --form-* variables that each theme sets in its own stylesheet, along with any rule
// that gives the forms the theme's own type. Sizes are in em from --form-size (15px in the mocks) so each theme's
// text size setting scales them.

export const formsCss = String.raw`
/* Comments, contact form, newsletter signup and support button: shared layout */
.comments,.comment-form,.contact-form,.support,.newsletter{font-family:var(--form-ui-font);font-size:var(--form-size,.9375rem)}
.comments{display:flex;flex-direction:column;gap:4px;color:var(--form-text)}
.comments-title{margin:0 0 6px;font-family:var(--form-title-font);font-size:1.6em;font-weight:var(--form-title-weight,700);line-height:1.2}
.comment-list,.comment-replies{list-style:none;margin:0;padding:0}
.comment{display:flex;flex-direction:column;gap:6px;padding:18px 0 4px}
.comment-list>.comment{border-top:1px solid var(--form-line)}
.comment-replies>.comment{margin-left:28px;padding-left:16px;border-left:2px solid var(--form-line)}
.comment-meta{margin:0;font-size:.8667em;color:var(--form-muted)}
.comment-name{color:var(--form-text);font-weight:600}
.comment-badge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:9px;background:var(--form-badge-bg);color:var(--form-badge-text);font-size:.8462em;font-weight:600;vertical-align:1px}
.comment-body{font-family:var(--form-body-font);font-size:1.1333em;line-height:1.6;overflow-wrap:anywhere}
.comment-body p{margin:0 0 .6em}
.comment-body p:last-child{margin-bottom:0}
.comment-body a{text-decoration:underline;text-underline-offset:3px}
.comment-deleted-note{margin:0;font-size:.8667em;font-style:italic;color:var(--form-muted)}
.comment-reply,.comment-cancel-reply{align-self:flex-start;display:inline-flex;align-items:center;min-height:32px;font-size:.8667em;font-weight:600;color:var(--form-text);cursor:pointer}
.comment-reply:hover,.comment-cancel-reply:hover{text-decoration:underline;text-underline-offset:3px}
.comments-closed{margin:12px 0 0;padding-top:18px;border-top:1px solid var(--form-line);font-size:.9333em;color:var(--form-muted)}

/* Pill: a <details> holds the form. An open box drops its pill from view, since the form has its own
   heading; the pill shows again on keyboard focus, so a keyboard can still close the box. */
.comment-pill{display:inline-flex;align-items:center;min-height:44px;margin-top:16px;padding:0 18px;border:var(--form-pill-border,1px solid var(--form-text));border-radius:var(--form-pill-radius,var(--form-button-radius,0));color:var(--form-pill-text,var(--form-text));font-size:.9333em;font-weight:500;cursor:pointer;list-style:none}
.comment-pill::-webkit-details-marker{display:none}
.comment-pill:hover{text-decoration:underline;text-underline-offset:3px}
.comment-pill:focus-visible{outline:2px solid var(--form-text);outline-offset:3px}
.pill-narrow{display:none}
.comment-form-box[open]>.comment-pill:not(:focus-visible){position:absolute;width:1px;height:1px;min-height:0;margin:0;padding:0;border:0;overflow:hidden;clip-path:inset(50%)}
/* A Reply, or a send the server refused, opens the form without the pill. Pointing at Reply first
   renders the form at no height: only a rendered radio takes the focus that scrolls to the form. */
@supports selector(::details-content){
.comments:has(.comment-reply:hover) .comment-form-box:not([open])::details-content{content-visibility:visible;height:0;overflow:clip}
.comments:has(.reply-radio:checked:not(#reply-to-none)) .comment-form-box:not([open])::details-content,.comments:has(.form-notice-error:target) .comment-form-box:not([open])::details-content{content-visibility:visible;height:auto;overflow:visible}
.comments:has(.reply-radio:checked:not(#reply-to-none)) .comment-pill,.comments:has(.form-notice-error:target) .comment-pill{display:none}
}

.comment-form,.contact-form{display:flex;flex-direction:column;gap:var(--form-gap,14px);color:var(--form-text)}
.comment-form{margin-top:24px;padding-top:18px;border-top:1px solid var(--form-line)}
.comment-form-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}
.comment-form-title{margin:0;font-family:var(--form-title-font);font-size:1.3333em;font-weight:var(--form-title-weight,700);line-height:1.3}
/* Only the checked radio's title shows; Cancel reply hides while the form is a new comment. */
.reply-radio:not(:checked)+.reply-title{display:none}
.reply-radio:focus-visible+.reply-title{outline:2px solid currentColor;outline-offset:3px}
.comment-form-head:has(#reply-to-none:checked) .comment-cancel-reply{display:none}
.form-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--form-gap,14px)}
.form-field{display:flex;flex-direction:column;gap:6px}
.field-label{font-size:.8667em;font-weight:600}
.field-hint{font-weight:400;color:var(--form-muted)}
.form-field input,.form-field textarea{box-sizing:border-box;width:100%;min-height:var(--form-field-height,44px);padding:10px 12px;border:1px solid var(--form-field-border);border-radius:var(--form-radius,0);background:var(--form-field-bg);color:var(--form-text);font:inherit}
.form-field textarea{line-height:1.5;resize:vertical}
.form-field input:focus-visible,.form-field textarea:focus-visible{outline:2px solid var(--form-text);outline-offset:1px}
.form-turnstile{min-height:65px}
.form-actions{display:flex;flex-wrap:wrap;align-items:center;gap:14px}
.form-button{min-height:var(--form-button-height,44px);padding:0 var(--form-button-padding,22px);border:var(--form-button-border,0);border-radius:var(--form-button-radius,0);background:var(--form-button-bg);color:var(--form-button-text);font:inherit;font-weight:600;cursor:pointer}
.form-button:focus-visible{outline:2px solid var(--form-text);outline-offset:3px}
.form-note{font-size:.8667em;color:var(--form-muted)}
/* The honeypot sits off the page rather than display:none, which some scripts check for. */
.form-honeypot{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.form-notices{display:contents}
.form-notice{display:none;margin:0;padding:12px 14px;border:1px solid;border-left-width:4px;border-radius:var(--form-radius,0);font-size:.9333em;scroll-margin-top:24px}
.form-notice:target{display:block}
.form-notice-success{border-color:var(--form-success,#1F7A3A)}
.form-notice-error{border-color:var(--form-error,#B42318)}
.contact-email{margin:0;font-size:.9333em;color:var(--form-muted)}
.contact-email a{color:var(--form-text);text-decoration:underline;text-underline-offset:3px}

.newsletter{display:flex;flex-direction:column;gap:12px;max-width:760px;margin:32px 0 0;padding-top:18px;border-top:1px solid var(--form-line);color:var(--form-text)}
.newsletter-title{margin:0;font-family:var(--form-title-font);font-size:1.3333em;font-weight:var(--form-title-weight,700);line-height:1.3}
.newsletter-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px}
.newsletter-row .form-field{flex:1 1 240px}
.newsletter .form-note{margin:0}

.support{margin:0}
.support-link{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border:var(--form-button-border,0);border-radius:var(--form-button-radius,0);background:var(--form-button-bg);color:var(--form-button-text);font-size:.8667em;font-weight:600;text-decoration:none}
.support-link:hover{text-decoration:underline;text-underline-offset:3px}
.support-link:focus-visible{outline:2px solid var(--form-text);outline-offset:3px}

@media (max-width:600px){
/* A phone shows the comments once their pill is pressed, or when an address or a Reply leads to them. */
.comments-folded:not(:has(.comment-form-box[open])):not(:has(:target)):not(:target):not(:has(.reply-radio:checked:not(#reply-to-none))) .comment-list{display:none}
.pill-wide{display:none}
.comments-folded .pill-narrow{display:inline}
.form-row{grid-template-columns:1fr}
.comment-replies>.comment{margin-left:10px;padding-left:12px}
.comment-reply,.comment-cancel-reply{min-height:44px}
}
`;
