// Step 3, Preview (ImportPreview mockup): what the file holds, and the choices before anything is
// added: a section for each category, a Kaku user for each author, images, comments, and whether
// published items go live or everything comes in as drafts.

import { api } from "../api";
import { h, uid } from "../dom";
import { href, navigateFromHere } from "../router";
import { fileSize } from "./format";
import { alreadyHereIn, countRow, IMPORT_SOURCE_NAMES, type ImportView, importFrame, importGroup, type MayBeHere, plural, publishedAndDrafts } from "./import-parts";
import { switchRow } from "./settings-rows";
import { withRecentSignIn } from "./reauth";
import { busy, button, errorMessage, notice, showProblem, toast } from "./ui";

/** Sources whose export has categories; the others have tags only, and every post goes to one section. */
const HAS_CATEGORIES = new Set(["wordpress"]);

function foundGroup(view: ImportView): HTMLElement {
  const { found } = view;
  const source = view.import.source;
  const posts = found.posts.published + found.posts.drafts;
  const pages = found.pages.published + found.pages.drafts;
  const categories = found.categories.filter((category) => category.name).length;
  const alreadyHere = alreadyHereIn(found).count;
  const rows = [
    countRow("Posts", publishedAndDrafts(found.posts.published, found.posts.drafts), String(posts)),
    pages > 0 ? countRow("Pages", publishedAndDrafts(found.pages.published, found.pages.drafts), String(pages)) : null,
    alreadyHere > 0 ? countRow("Already here", "An earlier import added these. They stay as they are", String(alreadyHere)) : null,
    countRow("Tags", "Kept as tags, up to 5 per post", String(found.tags)),
    HAS_CATEGORIES.has(source) ? countRow("Categories", "Mapped to sections below", String(categories)) : null,
    found.authors.length > 0 ? countRow("Authors", "Mapped to Kaku users below", String(found.authors.length)) : null,
    countRow("Images", "Uploaded to the old site and used in posts and pages", found.images.bytes === null ? String(found.images.count) : `${found.images.count}, ${fileSize(found.images.bytes)}`),
    found.comments > 0 ? countRow("Comments", "Approved comments and replies; spam and unapproved ones are left out", String(found.comments)) : null,
    ...found.skipped.map((group) =>
      countRow("Not imported", `${plural(group.count, "published item")} of the type “${group.type}”${source === "wordpress" ? ", from a plugin" : ""}; Kaku imports posts and pages`, String(group.count)),
    ),
  ];
  return importGroup(`Found in ${found.fileName}`, rows);
}

function pickTable(headings: [string, string], rows: { name: string; hint: string; more?: HTMLElement; select: HTMLSelectElement }[], extra = ""): HTMLElement {
  return h(
    "table",
    { class: ["tbl", "imp-table", extra] },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, headings[0]), h("th", { scope: "col", class: "imp-right" }, headings[1]))),
    h("tbody", {}, rows.map((row) => h("tr", {}, h("td", {}, h("span", { class: "set-label" }, h("span", {}, row.name), h("span", { class: "set-hint" }, row.hint), row.more)), h("td", { class: "imp-right" }, row.select)))),
  );
}

const choiceSelect = (label: string, choices: { value: string; label: string }[], value: string): HTMLSelectElement =>
  h("select", { class: ["inp", "set-select"], "aria-label": label }, choices.map((choice) => h("option", { value: choice.value, selected: choice.value === value }, choice.label)));

const dayMonthYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
/** "2 December", with the year once it is another one. */
const importDay = (iso: string): string => (new Date(iso).getFullYear() === new Date().getFullYear() ? dayMonth : dayMonthYear).format(new Date(iso));

/** The items an earlier import may have added: Kaku only sees the same title, so the owner decides about each. */
function matchesGroup(matches: MayBeHere[], selects: Map<number, HTMLSelectElement>): HTMLElement {
  const rows = matches.map(({ seq, kind, title, status, date, here }) => {
    const select = choiceSelect(`What to do with ${title}`, [{ value: "import", label: "Import it too" }, { value: "leave", label: "Leave it out" }], "import");
    selects.set(seq, select);
    const link = h("a", { class: "prose-link", href: href(`/${kind === "page" ? "pages" : "posts"}/${here.entryId}`) }, here.title || "(untitled)");
    return {
      name: title,
      hint: `${status === "draft" ? "Draft" : kind === "page" ? "Page" : "Post"} from ${dayMonthYear.format(new Date(date))}`,
      more: h("span", { class: "set-hint" }, "On your site: ", link, `, a ${here.isDraft ? "draft" : kind} from an import on ${importDay(here.importedAt)}`),
      select,
    };
  });
  return importGroup(
    "May already be here",
    [pickTable(["In the file", "What to do"], rows, "imp-matches")],
    "These have the same title as something an earlier import added, but Kaku can’t be sure they are the same. Whatever you choose, what is on your site stays as it is.",
  );
}

export function previewScreen(view: ImportView): HTMLElement {
  const { found, options } = view;
  const source = view.import.source;
  const sourceName = IMPORT_SOURCE_NAMES[source];
  if (!options) return importFrame(source, 3, [], [notice("This import has already started.", "info")]);

  const sectionSelects = new Map<string, HTMLSelectElement>();
  const sectionRows = found.categories.map((category) => {
    const name = category.name || (HAS_CATEGORIES.has(source) ? "No category" : "All posts");
    const select = choiceSelect(`Section for ${name}`, options.sections, options.defaultSections[category.name] ?? options.sections[0]?.value ?? "");
    sectionSelects.set(category.name, select);
    return { name, hint: plural(category.posts, "post"), select };
  });
  const matchSelects = new Map<number, HTMLSelectElement>();
  const matches = found.mayBeHere?.length ? matchesGroup(found.mayBeHere, matchSelects) : null;
  const authorSelects = new Map<string, HTMLSelectElement>();
  const you = options.users.find((user) => user.you)?.id ?? options.users[0]?.id ?? "";
  const userChoices = options.users.map((user) => ({ value: user.id, label: user.you ? `${user.name} (you)` : user.name }));
  const authorRows = found.authors.map((author) => {
    const match = options.users.find((user) => user.name.toLowerCase() === author.name.toLowerCase())?.id ?? you;
    const select = choiceSelect(`Kaku user for ${author.name}`, userChoices, match);
    authorSelects.set(author.key, select);
    const counts = [author.posts > 0 ? plural(author.posts, "post") : "", author.pages > 0 ? plural(author.pages, "page") : ""].filter(Boolean).join(", ");
    return { name: author.name, hint: [author.login, counts].filter(Boolean).join(" · "), select };
  });

  const imageHint = [plural(found.images.count, "image"), found.images.bytes === null ? "" : fileSize(found.images.bytes)].filter(Boolean).join(", ");
  const images = switchRow("Copy images into Media", `${imageHint}${found.images.place ? `, from ${found.images.place}` : ""}. Posts and pages point to the copies`, found.images.count > 0);
  const comments = switchRow("Import comments", `${plural(found.comments, "approved comment")} with their replies, names and dates. They appear under the posts as they did on the old site`, found.comments > 0);

  const statusName = uid("status");
  const live = `${plural(found.posts.published, "post")} and ${plural(found.pages.published, "page")} go live on your site when the import finishes, with their original dates. Drafts stay drafts`;
  const statusInputs = (["keep", "drafts"] as const).map((value) => h("input", { type: "radio", class: "int-opt-input", name: statusName, value, checked: value === "keep" }));
  const statusRows = [
    h("label", { class: "int-opt" }, statusInputs[0], h("span", { class: "set-label" }, "Keep each item’s state", h("span", { class: "set-hint" }, live))),
    h("label", { class: "int-opt" }, statusInputs[1], h("span", { class: "set-label" }, "Import everything as drafts", h("span", { class: "set-hint" }, "Nothing appears on your site until you publish it. Original dates are kept"))),
  ];

  const message = h("div", { class: "imp-message" });
  const start = button("Start import", (event) => {
    const go = navigateFromHere();
    message.replaceChildren();
    const body = {
      sections: Object.fromEntries([...sectionSelects].map(([name, select]) => [name, select.value])),
      authors: Object.fromEntries([...authorSelects].map(([key, select]) => [key, select.value])),
      leaveOut: [...matchSelects].filter(([, select]) => select.value === "leave").map(([seq]) => seq),
      copyImages: images.input.checked,
      importComments: comments.input.checked,
      status: statusInputs.find((input) => input.checked)?.value ?? "keep",
    };
    void busy(event.currentTarget as HTMLButtonElement, async () => {
      try {
        const started = await withRecentSignIn(() => api.post(`/imports/${view.import.id}/start`, body), "Importing");
        if (!started) return;
        await go(`/tools/import/${source}/${view.import.id}`, { replace: true });
      } catch (error) {
        showProblem(message, error);
      }
    });
  });
  const cancel = h("a", {
    class: "btn2",
    href: href("/tools"),
    onclick: (event: MouseEvent) => {
      event.preventDefault();
      const go = navigateFromHere();
      void api
        .delete(`/imports/${view.import.id}`)
        .catch((error: unknown) => toast(errorMessage(error), "error"))
        .finally(() => void go("/tools"));
    },
  }, "Cancel");

  const sections = importGroup(
    "Sections",
    [pickTable([`${HAS_CATEGORIES.has(source) ? `${sourceName} category` : `${sourceName} posts`}`, "Kaku section"], sectionRows)],
    HAS_CATEGORIES.has(source) ? "Each Kaku post belongs to one section. A post in more than one category goes to the section of its first category, and its other categories become tags." : "Each Kaku post belongs to one section.",
  );
  const authors = authorRows.length > 0 ? importGroup("Authors", [pickTable([`${sourceName} author`, "Kaku user"], authorRows)], "Posts keep their author. Kaku users are invite only, so to keep someone else as an author, invite them in Users first.") : null;
  const oldAddresses = found.example
    ? importGroup(
        "Old addresses",
        [
          h(
            "div",
            { class: "set-row" },
            h("span", { class: "imp-address" }, h("span", { class: "set-hint" }, "Old address"), h("span", {}, found.example.from)),
            h("span", { class: "set-hint", "aria-hidden": "true" }, "→"),
            h("span", { class: ["imp-address", "imp-right"] }, h("span", { class: "set-hint" }, "New address"), h("span", {}, found.example.to)),
          ),
        ],
        `Imported posts and pages${HAS_CATEGORIES.has(source) ? ", and category pages," : ""} get a permanent redirect from their old address, unless Kaku already uses that address, so links and search results keep working once this domain points at Kaku.`,
      )
    : null;

  return importFrame(source, 3, [cancel, start], [
    message,
    foundGroup(view),
    matches,
    sections,
    authors,
    found.images.count > 0 ? importGroup("Images", [images.element]) : null,
    found.comments > 0 ? importGroup("Comments", [comments.element]) : null,
    importGroup("Status", statusRows, undefined, { radiogroup: true }),
    oldAddresses,
  ]);
}
