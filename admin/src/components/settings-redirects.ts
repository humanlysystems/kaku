// Settings › Reading › Redirects (SettingsReadingRedirects mockup): every redirect the site keeps,
// with search, a count and Show more, a Remove button on each, and a form to add one by hand. Adding
// and removing take effect at once, apart from the tab's Save button, like Media's own actions.

import { api, query } from "../api";
import { itemActions } from "./item-actions";
import { newestLoad } from "./lists-loading";
import { afterTypingPause } from "./lists-search";
import { whileLocked } from "./settings-rows";
import { busy, button, errorMessage, iconButton, showFieldError, toast } from "./ui";
import { h, uid } from "../dom";
import { forgetField } from "../idle";
import { screenGuard } from "../router";

type Source = "import" | "address_change" | "manual";

interface Redirect {
  from: string;
  to: string;
  source: Source;
}

interface RedirectPage {
  redirects: Redirect[];
  total: number;
  pageSize: number;
}

const SOURCE_LABEL: Record<Source, string> = { import: "Import", address_change: "Address change", manual: "Added by hand" };

const plural = (count: number): string => `${count} ${count === 1 ? "redirect" : "redirects"}`;

function field(label: string): { element: HTMLElement; input: HTMLInputElement } {
  const id = uid("redirect");
  // The tab's Save changes leaves these out: only Add redirect sends them.
  const input = h("input", { id, class: "inp", dataset: { unsent: "" }, type: "text", autocomplete: "off", spellcheck: false, maxlength: 2000 });
  return { element: h("div", { class: "fld" }, h("label", { for: id }, label), input), input };
}

export function redirectsGroup(): HTMLElement {
  const search = h("input", { type: "search", class: ["inp", "rd-search"], placeholder: "Search addresses" });
  const count = h("span", { class: "rd-count" });
  const rows = h("tbody", {});
  const showing = h("span", { class: "set-hint" });
  const more: HTMLButtonElement = button("Show more", () => void load(true), { kind: "btn2", extraClass: "rd-more" });
  const moreRow = h("div", { class: ["set-row", "rd-more-row"] }, showing, more);
  let shown: Redirect[] = [];
  let total = 0;
  /** The search that `shown` answers. */
  let shownFor = "";
  let isLoading = false;
  const inOrder = newestLoad();
  const stillHere = screenGuard();

  const draw = () => {
    count.textContent = plural(total);
    rows.replaceChildren(...(shown.length ? shown.map(row) : [h("tr", {}, h("td", { colspan: 4, class: "muted" }, search.value.trim() ? "No redirects match." : "No redirects yet."))]));
    showing.textContent = `Showing ${shown.length} of ${total}`;
    moreRow.hidden = shown.length >= total;
  };

  /** Loads the first page again, or the next one after what is shown. */
  async function load(more = false): Promise<void> {
    // The rows are about to be replaced, so there is nothing to add the next ones to.
    if (more && isLoading) return;
    const text = search.value.trim();
    const next = more && text === shownFor;
    await inOrder(async (isNewest) => {
      isLoading = true;
      try {
        const page = await api.get<RedirectPage>(`/redirects${query({ q: text || undefined, offset: next ? shown.length : undefined })}`);
        if (!isNewest()) return;
        shown = next ? [...shown, ...page.redirects] : page.redirects;
        shownFor = text;
        total = page.total;
        draw();
      } catch (error) {
        if (isNewest() && stillHere()) toast(errorMessage(error), "error");
      } finally {
        if (isNewest()) isLoading = false;
      }
    });
  }

  function row(redirect: Redirect): HTMLTableRowElement {
    // The mockup removes at once, with no confirmation; adding the redirect again undoes it.
    const remove: HTMLButtonElement = iconButton("close", `Remove redirect from ${redirect.from}`, () =>
      void run(remove, async () => {
        await api.delete(`/redirects${query({ from: redirect.from })}`);
        toast("Redirect removed.");
        await load();
      }),
    );
    remove.classList.add("rd-remove");
    const cells = h("tr", {}, h("td", {}, redirect.from), h("td", {}, redirect.to), h("td", {}, SOURCE_LABEL[redirect.source]), h("td", { class: "end" }, remove));
    const run = itemActions(`redirect/${redirect.from}`, cells, () => load());
    return cells;
  }

  search.addEventListener("input", afterTypingPause(() => void load()));

  const from = field("Old address");
  const to = field("New address");
  // A div, not a form: the Reading tab is one form already, and forms cannot nest.
  const form = h("div", { class: "rd-add" }, from.element, to.element);
  const add: HTMLButtonElement = button(
    "Add redirect",
    () =>
      void busy(add, async () => {
        const sent = { from: from.input.value.trim(), to: to.input.value.trim() };
        try {
          // Both fields are emptied once this one is stored, so they take no next one before that.
          await whileLocked([from.element, to.element], () => api.post("/redirects", sent));
        } catch (error) {
          if (showFieldError(form, error, { from: from.input, to: to.input })) return;
          throw error;
        }
        for (const old of form.querySelectorAll(".field-error")) old.remove();
        // On a page kept for copying they took input again meanwhile.
        for (const [{ input }, value] of [[from, sent.from], [to, sent.to]] as const) {
          if (input.value.trim() !== value) continue;
          input.value = "";
          forgetField(input);
        }
        toast("Redirect added.");
        await load();
      }),
    { kind: "btn2" },
  );
  form.append(add);
  for (const input of [from.input, to.input])
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      add.click();
    });

  const searchLabel = h("label", {}, h("span", { class: "vh" }, "Search redirects"), search);
  const table = h(
    "table",
    { class: ["tbl", "rd-table"] },
    h("colgroup", {}, h("col", {}), h("col", {}), h("col", { class: "rd-col-from" }), h("col", { class: "rd-col-remove" })),
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Old address"), h("th", { scope: "col" }, "New address"), h("th", { scope: "col" }, "From"), h("th", { scope: "col" }, h("span", { class: "vh" }, "Remove")))),
    rows,
  );
  void load();
  return h(
    "section",
    { class: "set-group", id: "redirects", "aria-label": "Redirects" },
    h("h2", { class: "set-group-title" }, "Redirects"),
    h("div", { class: "set-card" }, h("div", { class: ["set-row", "rd-search-row"] }, searchLabel, count), h("div", { class: "panel-scroll" }, table), moreRow),
    h("h3", { class: "feed-subtitle" }, "Add redirect"),
    h("div", { class: "set-card" }, form),
    h("p", { class: "set-note" }, "Every redirect is permanent (301). Kaku adds one when a post or page changes its address and when you import a site. The new address can be on this site or a full address elsewhere. Removing a redirect makes the old address answer 404."),
  );
}
