// The admin's own 404 (NotFoundAdmin mockup).

import { linkButton } from "../components/ui";
import { h } from "../dom";
import type { Screen } from "../router";

const screen: Screen = {
  render: () =>
    h(
      "div",
      { class: "notfound" },
      h("span", { class: "notfound-code", "aria-hidden": "true" }, "404"),
      h("h1", { class: "notfound-title" }, "There’s no admin page here"),
      h("p", { class: "notfound-text" }, h("code", {}, location.pathname), " isn’t a page in the admin. It may have been a typo, or an old bookmark."),
      linkButton("Go to the dashboard", "/"),
    ),
};

export default screen;
