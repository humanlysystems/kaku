// The parts of the project form (ProjectEditor and ProjectEditorPortfolio mockups): the Project panel
// with icon, name, one line, group and status; Details; Photos; Links; Place and page; and the card
// preview beside them. Each part edits the
// shared draft and calls `changed`, which saves and redraws the preview.

import { PROJECT_LIMITS } from "../../../src/config";
import { type Child, h, replace, uid } from "../dom";
import { icon } from "../icons";
import { href } from "../router";
import { session } from "../session";
import { bone } from "./lists-loading";
import { GALLERY_MAX_IMAGES, GalleryEditor, galleryImage, type GallerySources } from "./editor-gallery";
import { tagField } from "./editor-publish-fields";
import { arrowIcon, kindYear, type ProjectFields, type ProjectLink, PROJECT_LINE_MAX, PROJECT_STATUSES, type ProjectRow, projectTile } from "./lists-projects";
import { button, linkButton } from "./ui";

const NEW_GROUP = "\u0000new";
const SLUG_MAX = 120;

export interface ProjectDraft {
  id: string;
  title: string;
  slug: string;
  fields: ProjectFields;
  tags: string[];
  iconUrl: string | null;
  /** Every project in display order, this one included. */
  all: ProjectRow[];
  /** The projects section from Settings › Reading, such as "Work" at /work. */
  sectionName: string | null;
  sectionPath: string | null;
}

export interface FormActions {
  changed: () => void;
  /** Resolves once the new icon is in the draft, or the upload failed and said so. */
  changeIcon: (control: HTMLButtonElement) => Promise<void>;
  removeIcon: () => void;
  move: (step: number) => void;
}

/** The address part made from a name, as the server's slugify does: "Pocket Atlas" → "pocket-atlas". */
export function slugFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
}

/** Addresses a project card may link to; the server refuses the rest. */
export function isLinkAddress(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    return ["https:", "http:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** The links worth saving: rows with an address the site may link to. */
export const savableLinks = (links: ProjectLink[]): ProjectLink[] => links.map((link) => ({ label: link.label.trim(), url: link.url.trim() })).filter((link) => link.url && isLinkAddress(link.url));

/** Whether a link is filled in but not saved, because its address is missing or not one the site may link to. */
export const hasUnsavedLink = (links: ProjectLink[]): boolean => links.filter((link) => link.label.trim() || link.url.trim()).length > savableLinks(links).length;

const sectionPanel = (title: string, ...children: Child[]) => {
  const id = uid("pe");
  return h("section", { class: ["panel", "pe-panel"], "aria-labelledby": id }, h("h2", { id, class: "pe-panel-title" }, title), children);
};

/** A panel whose title has a line of explanation beside it, as Details and Photos have. */
const explainedPanel = (title: string, explanation: string, ...children: Child[]) => {
  const id = uid("pe");
  return h("section", { class: ["panel", "pe-panel"], "aria-labelledby": id }, h("div", { class: "pe-panel-head" }, h("h2", { id, class: "pe-panel-title" }, title), h("span", { class: "hint" }, explanation)), children);
};

function iconRow(draft: ProjectDraft, actions: FormActions): HTMLElement {
  const holder = h("div", { class: "pe-icon" });
  const draw = () =>
    replace(
      holder,
      projectTile(draft.title, draft.iconUrl, true),
      h(
        "span",
        { class: "pe-icon-text" },
        h("span", { class: "pe-icon-actions" }, button("Change icon", (event) => void actions.changeIcon(event.currentTarget as HTMLButtonElement).then(draw), { kind: "btn2" }), draft.fields.iconMediaId ? button("Remove", removeIcon, { kind: "btn2" }) : null),
        h("span", { class: "hint" }, "Square PNG, JPEG or WebP, at least 256 px. Saved to media/projects/."),
      ),
    );
  function removeIcon(): void {
    actions.removeIcon();
    draw();
  }
  draw();
  return holder;
}

function textInput(label: string, value: string, onInput: (value: string) => void, options: { type?: string; max?: number; describedBy?: string; inputMode?: string } = {}): HTMLElement {
  const id = uid("pe");
  const input = h("input", { id, class: "inp", type: options.type ?? "text", value, maxlength: options.max, inputmode: options.inputMode, "aria-describedby": options.describedBy, oninput: () => onInput(input.value) });
  return h("div", { class: "fld" }, h("label", { for: id }, label), input);
}

function oneLineField(draft: ProjectDraft, actions: FormActions): HTMLElement {
  const id = uid("pe");
  const hintId = uid("pe");
  const counter = h("span", { class: "pe-counter" });
  const count = () => {
    counter.textContent = `${draft.fields.line.length} / ${PROJECT_LINE_MAX}`;
    counter.setAttribute("aria-label", `${draft.fields.line.length} of ${PROJECT_LINE_MAX} characters`);
  };
  const input = h("input", {
    id,
    class: "inp",
    type: "text",
    value: draft.fields.line,
    maxlength: PROJECT_LINE_MAX,
    "aria-describedby": hintId,
    oninput: () => {
      draft.fields.line = input.value;
      count();
      actions.changed();
    },
  });
  count();
  return h("div", { class: "fld" }, h("span", { class: "pe-label-row" }, h("label", { for: id }, "One line"), counter), input, h("span", { class: "hint", id: hintId }, "Shown on the project card."));
}

function groupField(draft: ProjectDraft, actions: FormActions): HTMLElement {
  const id = uid("pe");
  const groups = [...new Set([...draft.all.map((row) => readGroup(row)), draft.fields.group].filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const newName = h("input", {
    class: ["inp", "pe-new-group"],
    type: "text",
    "aria-label": "New group name",
    maxlength: 60,
    hidden: true,
    oninput: () => {
      draft.fields.group = newName.value.trim();
      actions.changed();
    },
  });
  const select = h(
    "select",
    {
      id,
      class: "inp",
      onchange: () => {
        newName.hidden = select.value !== NEW_GROUP;
        if (newName.hidden) draft.fields.group = select.value;
        else {
          draft.fields.group = newName.value.trim();
          newName.focus();
        }
        actions.changed();
      },
    },
    h("option", { value: "", selected: !draft.fields.group }, "No group"),
    groups.map((group) => h("option", { value: group, selected: group === draft.fields.group }, group)),
    h("option", { value: NEW_GROUP }, "New group…"),
  );
  return h("div", { class: "fld" }, h("label", { for: id }, "Group"), select, newName);
}

const readGroup = (row: ProjectRow): string => {
  try {
    const group: unknown = (JSON.parse(row.fields_json || "{}") as { group?: unknown }).group;
    return typeof group === "string" ? group : "";
  } catch {
    return "";
  }
};

function statusField(draft: ProjectDraft, actions: FormActions): HTMLElement {
  const id = uid("pe");
  const hintId = uid("pe");
  const select = h(
    "select",
    {
      id,
      class: "inp",
      "aria-describedby": hintId,
      onchange: () => {
        draft.fields.status = select.value as ProjectFields["status"];
        actions.changed();
      },
    },
    PROJECT_STATUSES.map((status) => h("option", { value: status.value, selected: status.value === draft.fields.status }, status.label)),
  );
  return h("div", { class: "fld" }, h("label", { for: id }, "Status"), select, h("span", { class: "hint", id: hintId }, "Paused and archived projects keep their page but leave the home page."));
}

export function basicsPanel(draft: ProjectDraft, actions: FormActions, onTitle: () => void): HTMLElement {
  return sectionPanel(
    "Project",
    iconRow(draft, actions),
    textInput("Name", draft.title, (value) => {
      draft.title = value;
      onTitle();
      actions.changed();
    }),
    oneLineField(draft, actions),
    h("div", { class: "fld-row" }, groupField(draft, actions), statusField(draft, actions)),
  );
}

function linkRow(draft: ProjectDraft, link: ProjectLink, index: number, actions: FormActions, redraw: (focusIndex?: number) => void): HTMLElement {
  const labelId = uid("link-label");
  const urlId = uid("link-url");
  const errorId = uid("link-error");
  const error = h("span", { class: "field-error", id: errorId, hidden: true }, "Use a full address, such as https://example.com.");
  const url = h("input", {
    id: urlId,
    class: "inp",
    type: "url",
    value: link.url,
    oninput: () => {
      link.url = url.value;
      actions.changed();
    },
    onblur: () => {
      const bad = Boolean(link.url.trim()) && !isLinkAddress(link.url.trim());
      error.hidden = !bad;
      url.toggleAttribute("aria-invalid", bad);
      if (bad) url.setAttribute("aria-describedby", errorId);
      else url.removeAttribute("aria-describedby");
    },
  });
  const label = h("input", {
    id: labelId,
    class: "inp",
    type: "text",
    value: link.label,
    maxlength: 60,
    oninput: () => {
      link.label = label.value;
      actions.changed();
    },
  });
  const remove = () => {
    draft.fields.links.splice(index, 1);
    actions.changed();
    redraw(Math.min(index, draft.fields.links.length - 1));
  };
  return h(
    "li",
    { class: "pe-link" },
    h("div", { class: "fld" }, h("label", { for: labelId }, "Label"), label),
    h("div", { class: "fld" }, h("label", { for: urlId }, "Address"), url, error),
    h("button", { type: "button", class: ["lists-move", "pe-link-remove"], "aria-label": `Remove link ${link.label || index + 1}`, onclick: remove }, icon("close", 14, 2)),
  );
}

export function linksPanel(draft: ProjectDraft, actions: FormActions): HTMLElement {
  const list = h("ol", { class: "pe-links" });
  const redraw = (focusIndex?: number) => {
    replace(list, draft.fields.links.map((link, index) => linkRow(draft, link, index, actions, redraw)));
    if (focusIndex !== undefined && focusIndex >= 0) list.querySelectorAll<HTMLInputElement>(".pe-link")[focusIndex]?.querySelector("input")?.focus();
  };
  redraw();
  const addLink = () => {
    draft.fields.links.push({ label: "", url: "" });
    redraw(draft.fields.links.length - 1);
  };
  const add = h("button", { type: "button", class: "pe-add-link", onclick: addLink }, "+ Add link");
  return sectionPanel("Links", list, add, h("span", { class: "hint" }, "The first link is the card’s main link."));
}

/** The Place and page panel, with ways to refresh the page address after the slug changes and the position after the list does. */
export function placePanel(draft: ProjectDraft, actions: FormActions): { element: HTMLElement; refreshAddress: () => void; refreshPosition: () => void } {
  const holder = h("div", { class: "pe-place" });
  const siteHost = (() => {
    try {
      return new URL(session.config?.siteOrigin ?? "").host;
    } catch {
      return "";
    }
  })();
  const draw = (focus?: "up" | "down") => {
    const position = draft.all.findIndex((row) => row.id === draft.id);
    const count = draft.all.length;
    const name = draft.title || "this project";
    const moveButton = (up: boolean) => {
      const moveThis = () => {
        actions.move(up ? -1 : 1);
        draw(up ? "up" : "down");
      };
      return h("button", { type: "button", class: "lists-move", dataset: { focus: up ? "up" : "down" }, "aria-label": `Move ${name} ${up ? "up" : "down"}`, disabled: up ? position <= 0 : position >= count - 1, onclick: moveThis }, arrowIcon(up));
    };
    const toggleOwnPage = () => {
      draft.fields.ownPage = ownPage.checked;
      actions.changed();
      draw();
      holder.querySelector<HTMLInputElement>(".pe-check")?.focus();
    };
    const ownPage = h("input", { type: "checkbox", class: "pe-check", checked: draft.fields.ownPage, onchange: toggleOwnPage });
    replace(
      holder,
      h(
        "div",
        { class: "pe-position" },
        h("span", { class: "pe-position-text", role: "status" }, "Position ", h("strong", {}, `${position + 1} of ${count}`), draft.sectionName ? ` in ${draft.sectionName}` : ""),
        h("span", { class: "pe-position-moves" }, moveButton(true), moveButton(false)),
      ),
      h("label", { class: "pe-own-page" }, ownPage, h("span", {}, "Give it its own page", h("span", { class: "hint", dataset: { pageAddress: "" } }, `At ${siteHost}/${draft.slug}.`))),
      draft.fields.ownPage ? h("div", { class: "pe-write" }, linkButton("Write the page", `/pages/${draft.id}`, { kind: "btn2" }), h("span", { class: "hint" }, "Opens the same editor as posts and pages.")) : null,
    );
    if (focus) holder.querySelector<HTMLElement>(`[data-focus="${focus}"]`)?.focus();
  };
  draw();
  const refreshAddress = () => {
    const hint = holder.querySelector("[data-page-address]");
    if (hint) hint.textContent = `At ${siteHost}/${draft.slug}.`;
  };
  return { element: sectionPanel("Place and page", holder), refreshAddress, refreshPosition: () => draw() };
}

/** Kind as free text, with the kinds used on other projects offered as a list and as buttons. */
function kindField(draft: ProjectDraft, actions: FormActions, kinds: Promise<string[]>): HTMLElement {
  const id = uid("pe");
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const datalist = h("datalist", { id: listId });
  const hint = h("span", { class: ["hint", "pe-suggestions"], id: hintId });
  const input = h("input", { id, class: "inp", type: "text", value: draft.fields.kind, maxlength: PROJECT_LIMITS.kindChars, list: listId, autocomplete: "off", "aria-describedby": hintId, oninput: () => setKind(input.value) });
  const setKind = (kind: string) => {
    draft.fields.kind = kind;
    actions.changed();
  };
  void kinds.then((names) => {
    replace(datalist, names.map((name) => h("option", { value: name })));
    if (names.length)
      replace(
        hint,
        "Used before:",
        names.map((name) => h("button", { type: "button", class: "pe-suggestion", onclick: () => ((input.value = name), setKind(name)) }, name)),
      );
  });
  return h("div", { class: "fld" }, h("label", { for: id }, "Kind"), input, datalist, hint);
}

/** Year, kind, client, role and tags (ProjectEditorPortfolio mockup), all optional. */
export function detailsPanel(draft: ProjectDraft, actions: FormActions, kinds: Promise<string[]>, tagSuggestions: Promise<string[]>): HTMLElement {
  const set = (key: "year" | "client" | "role") => (value: string) => {
    draft.fields[key] = value;
    actions.changed();
  };
  return explainedPanel(
    "Details",
    "All optional. Every built-in theme shows the ones you fill in on the project’s page.",
    h("div", { class: "fld-row" }, textInput("Year", draft.fields.year, set("year"), { max: 4, inputMode: "numeric" }), kindField(draft, actions, kinds)),
    h("div", { class: "fld-row" }, textInput("Client", draft.fields.client, set("client"), { max: PROJECT_LIMITS.clientChars }), textInput("Role", draft.fields.role, set("role"), { max: PROJECT_LIMITS.roleChars })),
    tagField(
      draft.tags,
      tagSuggestions,
      (tags) => {
        draft.tags = tags;
        actions.changed();
      },
      "The same tags as posts. A tag’s page lists its posts and projects together.",
    ),
  );
}

/** The project's photo gallery, edited with the post editor's gallery controls. */
export function photosPanel(draft: ProjectDraft, actions: FormActions, sources: GallerySources): HTMLElement {
  const holder = h("div", { class: "pe-photos" });
  let editor: GalleryEditor | null = null;
  const draw = () => {
    const gallery = draft.fields.gallery;
    if (!gallery) {
      editor = null;
      return replace(holder, button("Add images", () => void addFirst(), { kind: "btn2", icon: "plus" }));
    }
    if (editor) return editor.update(gallery);
    editor = new GalleryEditor(gallery, {
      pickImages: sources.pickImages,
      write: (changes) => {
        draft.fields.gallery = { ...draft.fields.gallery!, ...changes };
        actions.changed();
        draw();
      },
      remove: () => {
        draft.fields.gallery = null;
        actions.changed();
        draw();
      },
    });
    replace(holder, editor.dom);
  };
  const addFirst = async () => {
    const images = (await sources.pickImages(GALLERY_MAX_IMAGES)).filter((item) => item.mime.startsWith("image/")).map(galleryImage);
    if (!images.length) return;
    draft.fields.gallery = { layout: "grid", images };
    actions.changed();
    draw();
  };
  draw();
  return explainedPanel(
    "Photos",
    "A gallery on the project’s page, in every built-in theme. Visitors click a photo to see it full screen.",
    holder,
    h("span", { class: "hint" }, "Drag a photo by its handle to move it. Add images picks more from Media or uploads new ones. The first photo is the project’s cover in photo layouts."),
  );
}

/** "trailhead.example · Source code": the main link's host, then the other links' labels. */
function linkSummary(links: ProjectLink[]): string {
  return savableLinks(links)
    .map((link, index) => {
      if (index > 0 || !/^https?:/.test(link.url)) return link.label || link.url;
      try {
        return new URL(link.url).host;
      } catch {
        return link.label;
      }
    })
    .filter(Boolean)
    .join(" · ");
}

export function previewCard(draft: ProjectDraft): HTMLElement {
  return h(
    "div",
    { class: "pe-preview-card" },
    h("div", { class: "pe-preview-top" }, projectTile(draft.title, draft.iconUrl), kindYear(draft.fields) ? h("span", { class: "lists-project-group" }, kindYear(draft.fields)) : null),
    h("span", { class: "lists-project-title" }, draft.title || "Untitled"),
    h("span", { class: "lists-project-line" }, draft.fields.line),
    h("span", { class: "hint" }, linkSummary(draft.fields.links)),
  );
}

export function previewAside(draft: ProjectDraft, card: HTMLElement): HTMLElement {
  const where = draft.sectionPath ?? "the projects list";
  return h("aside", { class: "pe-aside", "aria-label": "Card preview" }, h("h2", { class: "pe-aside-title" }, "Card preview"), card, h("span", { class: "hint" }, `What the card shows on ${where} and in the home page’s projects block. The active theme decides its layout. Client and role show only on the project’s page.`));
}

export const backLink = () => h("a", { class: "pe-back", href: href("/projects") }, "← Projects");

/** Loading shape for the form: back link, title, then panels beside the preview. */
export function projectSkeleton(): HTMLElement {
  return h(
    "div",
    { class: "lists-sk-screen", "aria-hidden": "true" },
    h("div", { class: "lists-sk-head" }, bone("lists-sk-title"), bone("lists-sk-action")),
    h("div", { class: "pe-body" }, h("div", { class: "pe-main" }, [1, 2, 3].map(() => h("div", { class: ["panel", "pe-panel"] }, bone("lists-sk-w40p"), bone("lists-sk-field"), bone("lists-sk-field")))), h("div", { class: "pe-aside" }, bone("lists-sk-preview"))),
  );
}
