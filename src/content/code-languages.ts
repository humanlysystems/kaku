// The languages a code block can name. The editor's language menu, the stored body and the site's
// colouring (src/render/code.ts) all read this list, so a language is either known everywhere or
// nowhere. The editor and import code import only this file, never the highlighter.

/** Each language Kaku colours: its stored id and the name the editor menu shows. */
export const CODE_LANGUAGES = [
  { id: "bash", label: "Shell" },
  { id: "c", label: "C" },
  { id: "cpp", label: "C++" },
  { id: "csharp", label: "C#" },
  { id: "css", label: "CSS" },
  { id: "diff", label: "Diff" },
  { id: "dockerfile", label: "Dockerfile" },
  { id: "go", label: "Go" },
  { id: "ini", label: "INI / TOML" },
  { id: "java", label: "Java" },
  { id: "javascript", label: "JavaScript" },
  { id: "json", label: "JSON" },
  { id: "kotlin", label: "Kotlin" },
  { id: "php", label: "PHP" },
  { id: "python", label: "Python" },
  { id: "ruby", label: "Ruby" },
  { id: "rust", label: "Rust" },
  { id: "sql", label: "SQL" },
  { id: "swift", label: "Swift" },
  { id: "typescript", label: "TypeScript" },
  { id: "xml", label: "HTML / XML" },
  { id: "yaml", label: "YAML" },
] as const;

export type CodeLanguage = (typeof CODE_LANGUAGES)[number]["id"];

const KNOWN = new Set<string>(CODE_LANGUAGES.map((language) => language.id));

/** Other names writers and other tools use, mapped to the stored id. */
const ALIASES: Readonly<Record<string, CodeLanguage>> = {
  sh: "bash", shell: "bash", zsh: "bash", console: "bash",
  "c++": "cpp", cc: "cpp", hpp: "cpp", "c#": "csharp", cs: "csharp",
  patch: "diff", docker: "dockerfile", golang: "go", toml: "ini",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  kt: "kotlin", py: "python", rb: "ruby", rs: "rust",
  ts: "typescript", tsx: "typescript", html: "xml", svg: "xml", yml: "yaml",
};

/**
 * The stored id for a language name from a class (`language-rs`, `lang-ts`) or the menu, or "" for
 * none or one Kaku does not colour. Unknown names become "" rather than an error, so pasted code
 * from any site keeps its text.
 */
export function codeLanguage(name: string): CodeLanguage | "" {
  const lowered = name.trim().toLowerCase();
  if (KNOWN.has(lowered)) return lowered as CodeLanguage;
  return Object.hasOwn(ALIASES, lowered) ? ALIASES[lowered]! : "";
}

/** The language named by an element's classes (`language-x` or `lang-x`), or "". */
export function languageFromClasses(classes: string): CodeLanguage | "" {
  for (const name of classes.split(/\s+/)) {
    const match = /^(?:language|lang)-(.+)$/.exec(name);
    const language = match ? codeLanguage(match[1]!) : "";
    if (language) return language;
  }
  return "";
}
