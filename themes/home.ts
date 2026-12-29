// The home page a theme sets out, on the site's own sections. It loads no theme.json and names no database type, so
// the admin's Settings › Reading works it out as the server does, sections not saved yet included.

export type HomeBlock =
  | { kind: "intro" }
  | { kind: "latest"; section: string; count: number }
  | { kind: "projects"; section: string }
  | { kind: "page"; entryId: string }
  /** The newest notes, a pinned one first (MinimalHomeNotes mockup). */
  | { kind: "notes"; count: number };

/** What a home page needs to know of the theme and of a section. */
export interface HomeTheme {
  homeDefault: readonly string[];
}
interface HomeSection {
  path: string;
  type: "post" | "project";
}

const DEFAULT_LATEST_COUNT = 5;

/**
 * The home page a theme sets out, from its homeDefault, on the site's own sections: "latest:<name>"
 * takes the post section at /<name>, else the first post section; "projects:<name>" the same for
 * projects. A block with no section to show is left out. Pages and the Notes block the owner placed on
 * the home page stay, after the theme's blocks, since notes are not a section a theme can name; a
 * latest block keeps the count the owner gave that section.
 */
export function themeHome(theme: HomeTheme, sections: readonly HomeSection[], current: readonly HomeBlock[]): HomeBlock[] {
  const sectionFor = (type: HomeSection["type"], name: string) => sections.find((item) => item.type === type && item.path === `/${name}`) ?? sections.find((item) => item.type === type);
  const blocks = theme.homeDefault.flatMap((entry): HomeBlock[] => {
    const [kind, name = ""] = entry.split(":");
    if (kind === "intro") return [{ kind: "intro" }];
    const found = sectionFor(kind === "projects" ? "project" : "post", name);
    if (!found) return [];
    if (kind === "projects") return [{ kind: "projects", section: found.path }];
    const count = current.find((block) => block.kind === "latest" && block.section === found.path);
    return [{ kind: "latest", section: found.path, count: count?.kind === "latest" ? count.count : DEFAULT_LATEST_COUNT }];
  });
  return [...blocks, ...current.filter((block) => block.kind === "page" || block.kind === "notes")];
}

/** The theme's home page alone: what `current` adds of its own is left out, and only its post counts stay. */
export const ownThemeHome = (theme: HomeTheme, sections: readonly HomeSection[], current: readonly HomeBlock[]): HomeBlock[] =>
  themeHome(theme, sections, current.filter((block) => block.kind === "latest"));

/** True while the home page is still the one `theme` sets out: only its post counts may differ. */
export function homeFollowsTheme(theme: HomeTheme, { sections, home }: { sections: readonly HomeSection[]; home: readonly HomeBlock[] }): boolean {
  return JSON.stringify(ownThemeHome(theme, sections, home)) === JSON.stringify(home);
}
