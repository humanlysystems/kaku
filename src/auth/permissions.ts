// What each role may do (docs/design.md, "Data model"). Every API action asks here on the server.

import type { Role } from "../config";

export type Capability =
  | "write_own"
  | "edit_others"
  | "pages_projects"
  | "upload_media"
  | "delete_any_media"
  | "menus_theme"
  | "settings"
  | "users"
  | "export"
  | "site_versions"
  | "messages";

const GRANTS: Record<Role, ReadonlySet<Capability>> = {
  owner: new Set<Capability>(["write_own", "edit_others", "pages_projects", "upload_media", "delete_any_media", "menus_theme", "settings", "users", "export", "site_versions", "messages"]),
  editor: new Set<Capability>(["write_own", "edit_others", "pages_projects", "upload_media", "delete_any_media", "menus_theme", "messages"]),
  author: new Set<Capability>(["write_own", "upload_media"]),
};

export const can = (role: Role, capability: Capability): boolean => GRANTS[role].has(capability);
