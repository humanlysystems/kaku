// The message list beside the reading pane (Messages mockup): sender, time, the first line and a
// second line, with an orange dot for messages not read yet.

import { h } from "../dom";
import { formatDateTime } from "./format";
import { languageCode, languageName, listTime, type Message, shownText } from "./messages-format";

/** The first line of the message, and what goes on the line under it. */
function lines(message: Message): { first: string; second: string } {
  const [first = "", ...rest] = shownText(message).trim().split(/\n+/);
  if (message.body_translated && message.language) return { first, second: `Translated from ${languageName(message.language)}` };
  return { first, second: rest.join(" ") };
}

export function messageLink(message: Message, address: string, isOpen: boolean, onOpen: (event: MouseEvent) => void): HTMLAnchorElement {
  const unread = message.status === "new";
  const { first, second } = lines(message);
  return h(
    "a",
    { class: ["msg-item", unread && "msg-item-unread"], href: address, "aria-current": isOpen ? "true" : undefined, "data-id": message.id, onclick: onOpen },
    h("span", { class: "msg-dot-holder" }, unread ? [h("span", { class: "msg-dot", "aria-hidden": "true" }), h("span", { class: "vh" }, "Unread.")] : null),
    h(
      "span",
      { class: "msg-item-text" },
      h("span", { class: "msg-item-top" }, h("span", { class: "ellipsis" }, message.name || "No name"), h("time", { class: "msg-item-time", datetime: message.created_at, title: formatDateTime(message.created_at) }, listTime(message.created_at))),
      h("span", { class: "msg-item-first" }, h("span", { class: "ellipsis" }, first), message.body_translated && message.language ? h("span", { class: ["pill", "pill-muted", "msg-pill"] }, languageCode(message.language)) : null),
      second ? h("span", { class: ["msg-item-second", "ellipsis"] }, second) : null,
    ),
  );
}
