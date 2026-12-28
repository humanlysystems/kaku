// The rail's + menu (Rail mockup): what can be started from anywhere in the admin, each with a letter
// that picks it. How the menu opens and closes is in rail-menus.ts, shared with the rail's other menus.

import { h } from "../dom";
import { icon, type IconName } from "../icons";
import { can, type Me, session } from "../session";
import { type RailMenu, railMenu, type RailRow } from "./rail-menus";

interface QuickItem {
  label: string;
  description: string;
  to: string;
  icon: IconName;
  /** The letter that picks the item while the menu is open. */
  key: string;
  visible: (person: Me | null) => boolean;
}

/** New entries are refused while the site is restored, so these items pause. */
const NEW_ENTRIES: QuickItem[] = [
  { label: "Post", description: "Write something new", to: "/posts/new", icon: "posts", key: "P", visible: () => true },
  { label: "Project", description: "Show your work or an app", to: "/projects/new", icon: "projects", key: "J", visible: (person) => can("pagesProjects", person) },
  { label: "Note", description: "A quick thought", to: "/notes", icon: "notes", key: "N", visible: () => true },
  { label: "Page", description: "About, contact and others", to: "/pages/new", icon: "pages", key: "G", visible: (person) => can("pagesProjects", person) },
];

const UPLOAD: RailRow = { label: "Upload media", description: "Images and PDFs", to: "/media", icon: "upload", key: "U" };

export function quickAdd(person: Me | null): RailMenu {
  const paused = Boolean(session.maintenance?.on);
  const entries = NEW_ENTRIES.filter((item) => item.visible(person)).map(({ visible: _visible, ...item }): RailRow =>
    paused ? { ...item, off: true, description: "Paused during maintenance", title: "Paused during maintenance" } : item,
  );
  const button = h("button", { type: "button", class: "rail-plus", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Add new" }, icon("plus", 19));
  return railMenu("add", "Add new", button, [entries, [UPLOAD]]);
}
