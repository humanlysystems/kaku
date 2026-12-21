// The admin's own 404 (NotFoundAdmin mockup).

import { linkButton } from "../components/ui";
import { h } from "../dom";
import type { Screen } from "../router";

const screen: Screen = {
  render: () =>
    h(
      "div",
      { class: "notfound" },
      h("p", { class: "notfound-code" }, "404"),
      h("h1", { class: "page-title" }, "There’s nothing at this address"),
      h("p", { class: "muted" }, "The page may have moved, or the link has a typo."),
      linkButton("Back to the dashboard", "/"),
    ),
};

export default screen;
