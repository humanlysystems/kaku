// The card the sign-in, code and invite screens share (Login and LoginCode mockups).

import markDark from "../assets/kaku-mark-dark-32.png";
import markLight from "../assets/kaku-mark-light-32.png";
import { type Child, h } from "../dom";
import { session } from "../session";
import { siteMark } from "./ui";

export function signInCard(title: string, text: Child, ...children: Child[]): HTMLElement {
  const siteTitle = session.config?.siteTitle ?? "Site";
  return h(
    "div",
    { class: "signin" },
    h("div", { class: "signin-card" }, siteMark(siteTitle, session.config?.iconUrl ?? null, true), h("div", { class: "signin-head" }, h("h1", { class: "signin-title" }, title), text ? h("p", { class: "signin-text" }, text) : null), children),
    h(
      "p",
      { class: "signin-credit" },
      h("picture", {}, h("source", { srcset: markDark, media: "(prefers-color-scheme: dark)" }), h("img", { src: markLight, alt: "", width: 16, height: 16 })),
      h("span", {}, h("a", { href: "https://getkaku.org", class: "link" }, "Kaku"), ", by ", h("a", { href: "https://humanly.is", class: "link" }, "Humanly Systems")),
    ),
  );
}
